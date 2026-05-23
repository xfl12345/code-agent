/**
 * Container 工具 —— 在一次性容器中执行命令，提供隔离的执行环境
 *
 * 设计思路：
 * - 容器化执行是 Agent 安全模型的核心能力之一。Agent 可能需要执行不受信任的代码、
 *   安装临时依赖、或在不同操作系统环境中运行命令，容器提供了完美的隔离层。
 * - 实现 `AvailableTool` 接口而非普通的 `Tool`，是因为容器运行时（Docker/Podman）
 *   可能未安装在宿主机上。工具系统需要在启动时检测可用性，不可用时跳过注册或
 *   向用户提示，而非在运行时才发现失败。
 * - 自动回退机制：优先使用用户配置的运行时（Docker 或 Podman），
 *   如果不可用则自动尝试另一种。这种设计让工具在不同环境中都能工作，
 *   用户无需关心底层使用的是 Docker 还是 Podman。
 * - 强制使用 `--rm` 参数，确保每次执行后容器被自动销毁，
 *   避免容器残留占用磁盘空间，符合"一次性执行"的设计理念。
 * - 默认使用 `ubuntu:24.04` 镜像，这是一个稳定、轻量且广泛可用的基础镜像。
 */
import { ToolAvailability } from "../../core/tool.ts";
import type { AvailableTool } from "../../core/tool.ts";
import type { Tool, ToolInfo, ToolCall, ToolResult } from "../../core/tool.ts";
import { LiteralParameterType } from "../../core/tool.ts";

export class ContainerTool implements AvailableTool {
  // 实际使用的运行时命令，可能与 preferredRuntime 不同（回退场景）
  private runtimeCommand: string;
  // 是否已完成可用性检测，避免重复检测
  private checked = false;
  // 当前可用性状态："checking" | "available" | "unavailable"
  private _availability: ToolAvailability = ToolAvailability.Checking;

  /**
   * @param preferredRuntime 用户偏好的容器运行时（docker 或 podman）
   * @param defaultImage 默认容器镜像，ubuntu:24.04 是稳定且轻量的选择
   * @param timeout 容器执行超时时间，默认 60 秒，比 bash 工具的 30 秒更长，
   *                因为容器启动需要额外时间（拉取镜像、初始化文件系统等）
   */
  constructor(
    private readonly preferredRuntime: "docker" | "podman" = "docker",
    private readonly defaultImage = "ubuntu:24.04",
    private readonly timeout = 60000,
  ) {
    // 初始设为首选运行时，后续 checkAvailability 可能会修改为回退运行时
    this.runtimeCommand = preferredRuntime;
  }

  /** 获取当前可用性状态，供工具注册表查询 */
  get availability(): ToolAvailability {
    return this._availability;
  }

  /**
   * 检测容器运行时的可用性。
   *
   * 策略：
   * 1. 优先检测用户配置的首选运行时。
   * 2. 如果首选不可用，自动尝试另一种运行时作为回退。
   *    （Docker 和 Podman 的 CLI 高度兼容，可以互换使用）
   * 3. 两种都不可用时标记为 "unavailable"。
   *
   * 使用 `checked` 标志实现缓存，避免每次执行命令时都重新检测。
   * 这种"检测一次、缓存结果"的模式适合启动时调用。
   */
  async checkAvailability(): Promise<ToolAvailability> {
    // 已经检测过，直接返回缓存结果
    if (this.checked) {
      return this._availability;
    }

    // 优先检测首选 runtime，不可用则回退到另一种
    // Docker 和 Podman 的命令行接口高度兼容，可以无缝切换
    if (await this.probeCommand(this.preferredRuntime)) {
      this.runtimeCommand = this.preferredRuntime;
      this._availability = ToolAvailability.Available;
    } else if (this.preferredRuntime === "docker" && await this.probeCommand("podman")) {
      // 用户偏好 Docker 但 Docker 不可用，回退到 Podman
      this.runtimeCommand = "podman";
      this._availability = ToolAvailability.Available;
    } else if (this.preferredRuntime === "podman" && await this.probeCommand("docker")) {
      // 用户偏好 Podman 但 Podman 不可用，回退到 Docker
      this.runtimeCommand = "docker";
      this._availability = ToolAvailability.Available;
    } else {
      // 两种运行时都不可用，标记为不可用
      this._availability = ToolAvailability.Unavailable;
    }

    // 标记已完成检测，后续调用直接返回缓存结果
    this.checked = true;
    return this._availability;
  }

  /**
   * 声明工具元信息。
   * - description 动态包含实际使用的运行时名称，让 LLM 知道底层是用 Docker 还是 Podman。
   * - image 参数可选，未指定时使用默认镜像，简化常见场景的使用。
   * - description 中强调"一次性容器"和"自动销毁"，让 LLM 理解容器的生命周期。
   */
  info(): ToolInfo {
    return {
      name: "container",
      description: `Run a command in a one-time disposable container (${this.runtimeCommand}). Only supports --rm (auto-remove) containers. The container is destroyed after execution.`,
      parameters: {
        type: "object",
        properties: {
          command: {
            type: LiteralParameterType.String,
            description: "The command to execute inside the container",
          },
          image: {
            type: LiteralParameterType.String,
            description: `Container image to use (default: ${this.defaultImage})`,
          },
        },
        required: ["command"],
      },
    };
  }

  /**
   * 执行容器命令。
   *
   * 流程：可用性检查 -> 解析参数 -> 构造容器命令 -> 执行 -> 拼装输出。
   *
   * 关键设计决策：
   * - 执行前再次检查可用性，防御性编程：即使启动时检测过，
   *   运行时环境也可能发生变化（如 Docker daemon 崩溃）。
   * - 强制 `--rm` 确保容器执行后被销毁，不留残留。
   * - 使用 `bash -c` 包装命令，支持管道等复合操作，与 BashTool 保持一致。
   * - stdout/stderr 分开捕获后合并输出，便于 LLM 区分信息来源。
   */
  async execute(call: ToolCall): Promise<ToolResult> {
    // 防御性检查：运行时不可用时直接返回错误，不尝试执行
    if (this._availability !== ToolAvailability.Available) {
      return {
        callId: call.callId,
        content: `Container runtime not available (${this.preferredRuntime}/podman not found)`,
        isError: true,
      };
    }

    // LLM 传入的 arguments 是 JSON 字符串，需要手动解析
    const args = JSON.parse(call.arguments) as {
      command: string;
      image?: string;
    };

    // 使用用户指定的镜像，或默认镜像
    const image = args.image ?? this.defaultImage;

    // 构造容器运行命令参数
    // 强制 --rm：容器执行完毕后自动删除，确保一次性使用
    // 使用 bash -c 包装命令，支持管道、变量展开等复合操作
    const cmdArgs = ["run", "--rm", image, "bash", "-c", args.command];

    try {
      const command = new Deno.Command(this.runtimeCommand, {
        args: cmdArgs,
        stdout: "piped",
        stderr: "piped",
      });

      const result = await command.output();
      // 将 stdout 和 stderr 从字节流解码为字符串
      const stdout = new TextDecoder().decode(result.stdout);
      const stderr = new TextDecoder().decode(result.stderr);

      // 按优先级拼装输出：stdout 在前，stderr 在后
      let output = "";
      if (stdout.length > 0) {
        output += stdout;
      }
      if (stderr.length > 0) {
        if (output.length > 0) {
          output += "\n";
        }
        // [stderr] 标签帮助 LLM 区分标准输出和错误输出
        output += "[stderr]\n" + stderr;
      }

      // 非零退出码附加到输出末尾，供 LLM 诊断问题
      if (result.code !== 0) {
        output += `\n[exit code: ${result.code}]`;
      }

      return {
        callId: call.callId,
        content: output,
        // 退出码非零标记为错误，触发 Agent 的错误处理逻辑
        isError: result.code !== 0,
      };
    } catch (err) {
      // 捕获容器启动失败、镜像拉取失败等异常
      return {
        callId: call.callId,
        content: `Failed to run container: ${(err as Error).message}`,
        isError: true,
      };
    }
  }

  /**
   * 探测指定命令是否可用。
   *
   * 通过执行 `--version` 来检测，这是因为：
   * - `--version` 是 Docker/Podman 通用的轻量命令，不会产生副作用。
   * - 如果命令不存在，Deno.Command 会抛出异常，被 catch 捕获返回 false。
   * - 如果命令存在但执行失败（退出码非零），也返回 false，
   *   因为这可能意味着安装有问题。
   */
  private async probeCommand(name: string): Promise<boolean> {
    try {
      const command = new Deno.Command(name, { args: ["--version"], stdout: "piped", stderr: "piped" });
      const result = await command.output();
      // 退出码为 0 表示命令存在且正常工作
      return result.code === 0;
    } catch {
      // 命令不存在时 Deno 会抛出异常，返回 false
      return false;
    }
  }
}
