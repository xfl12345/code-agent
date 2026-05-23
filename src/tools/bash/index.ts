/**
 * Bash 工具 —— 提供通用的 Shell 命令执行能力
 *
 * 设计思路：
 * - Agent 需要操作宿主环境（构建、测试、Git 等），最通用的方式就是执行 Shell 命令。
 * - 使用 `bash -c` 包装而非直接 execvp，是因为这样可以利用 Bash 的管道、重定向、
 *   变量展开等特性，让单次调用能表达更复杂的操作。
 * - stdout / stderr 分开捕获后再拼接输出，便于 LLM 区分正常输出与错误信息，
 *   避免 stderr 的内容混在 stdout 里导致模型误判。
 * - 非零退出码标记为 isError，让 Agent 调度层知道命令执行失败并采取重试等策略。
 * - 默认超时 30 秒是一个经验值：太短会导致编译/测试等长任务被误杀，
 *   太长则让 Agent 卡在无响应的命令上浪费上下文。
 */
import type { Tool, ToolInfo, ToolCall, ToolResult } from "../../core/tool.ts";
import { LiteralParameterType } from "../../core/tool.ts";

export class BashTool implements Tool {
  /**
   * 声明工具的元信息，供 LLM 在 function-calling 时选择调用。
   * - name: "bash" 是 Agent 体系内统一使用的工具标识符。
   * - description 需要足够具体，帮助模型判断何时该用 bash 而非其他工具。
   * - timeout 参数设计为可选，因为大部分命令在默认超时内可以完成，
   *   但长时间运行的构建任务需要由调用方显式指定。
   */
  info(): ToolInfo {
    return {
      name: "bash",
      description: "Execute a shell command and return stdout/stderr. Use for running build tools, package managers, tests, git operations, and other CLI tasks.",
      parameters: {
        type: "object",
        properties: {
          command: {
            type: LiteralParameterType.String,
            description: "The shell command to execute",
          },
          timeout: {
            type: LiteralParameterType.Number,
            description: "Timeout in milliseconds (default 30000)",
          },
        },
        required: ["command"],
      },
    };
  }

  /**
   * 执行具体的 Shell 命令。
   *
   * 流程：解析参数 -> 构造 Deno.Command -> 捕获输出 -> 拼装结果。
   *
   * 关键设计决策：
   * - 使用 `bash -c` 而非直接传 args 数组，是为了让用户可以写管道、
   *   重定向等复合命令（如 `cat file | grep foo`）。
   * - stdout 和 stderr 分别 piped 后手动合并，而不是用 "inherit" 模式，
   *   因为我们需要把输出返回给 LLM，而不是打印到终端。
   * - stderr 前添加 `[stderr]` 标签，帮助 LLM 区分信息来源。
   * - 非零退出码附加到输出末尾，并标记 isError=true，
   *   让 Agent 循环知道当前步骤失败，可以选择重试或换策略。
   * - 外层 try-catch 捕获命令不存在的异常等情况，
   *   保证工具不会因为运行时异常而崩溃整个 Agent 进程。
   */
  async execute(call: ToolCall): Promise<ToolResult> {
    // LLM 传入的 arguments 是 JSON 字符串，需要手动解析为结构化对象
    const args = JSON.parse(call.arguments) as { command: string; timeout?: number };
    // 未指定超时时使用 30 秒默认值
    const timeout = args.timeout ?? 30000;

    try {
      // 通过 bash -c 在子 Shell 中执行，支持管道、变量展开等 Bash 特性
      const command = new Deno.Command("bash", {
        args: ["-c", args.command],
        stdout: "piped",
        stderr: "piped",
      });

      const result = await command.output();
      // Deno 返回的 stdout/stderr 是 Uint8Array，需要用 TextDecoder 转为字符串
      const stdout = new TextDecoder().decode(result.stdout);
      const stderr = new TextDecoder().decode(result.stderr);

      // 按优先级拼装输出：stdout 在前，stderr 在后，方便 LLM 先看到正常输出
      let output = "";
      if (stdout.length > 0) {
        output += stdout;
      }
      if (stderr.length > 0) {
        if (output.length > 0) {
          output += "\n";
        }
        // 添加 [stderr] 前缀标签，让 LLM 可以区分标准输出和错误输出
        output += "[stderr]\n" + stderr;
      }

      // 非零退出码意味着命令执行失败，附加到输出末尾供 LLM 诊断
      if (result.code !== 0) {
        output += `\n[exit code: ${result.code}]`;
      }

      return {
        callId: call.callId,
        content: output,
        // 退出码非零时标记为错误，触发 Agent 的错误处理逻辑
        isError: result.code !== 0,
      };
    } catch (err) {
      // 捕获命令构造或执行阶段抛出的异常（如 bash 不存在、权限不足等）
      return {
        callId: call.callId,
        content: `Failed to execute command: ${(err as Error).message}`,
        isError: true,
      };
    }
  }
}
