/**
 * Grep 工具 —— 基于正则表达式在文件中搜索匹配行
 *
 * 设计思路：
 * - Agent 需要在代码库中查找特定内容（如函数定义、字符串引用等），
 *   grep 是最直接有效的文本搜索手段。
 * - 委托给系统 `grep` 命令而非用 JavaScript 实现正则搜索，原因是：
 *   1) 系统 grep 经过数十年优化，性能远超 JS 实现。
 *   2) 系统 grep 原生支持递归搜索、文件过滤等特性，无需重复造轮子。
 *   3) 减少 Agent 进程内的计算开销，让 Agent 进程专注于 LLM 推理调度。
 * - 使用 `outputSync` 同步执行而非异步，因为 grep 通常是快速操作，
 *   同步调用简化了代码逻辑，避免了异步迭代的复杂性。
 * - 提供 include 参数用于文件类型过滤，避免在不相关文件（如 node_modules）中搜索，
 *   减少无关结果对 LLM 上下文的干扰。
 */
import type { Tool, ToolInfo, ToolCall, ToolResult } from "../../core/tool.ts";
import { LiteralParameterType } from "../../core/tool.ts";
import { resolve } from "@std/path";

export class GrepTool implements Tool {
  /**
   * 声明工具元信息。
   * - pattern 是必填的，搜索必须指定目标正则表达式。
   * - include 参数支持 glob 模式过滤文件类型，让搜索结果更精准。
   * - description 中明确说明返回格式（带文件路径和行号），帮助 LLM 理解输出结构。
   */
  info(): ToolInfo {
    return {
      name: "grep",
      description: "Search for a regex pattern in files. Returns matching lines with file paths and line numbers.",
      parameters: {
        type: "object",
        properties: {
          pattern: {
            type: LiteralParameterType.String,
            description: "Regular expression pattern to search for",
          },
          path: {
            type: LiteralParameterType.String,
            description: "File or directory to search in (default: current directory)",
          },
          include: {
            type: LiteralParameterType.String,
            description: 'File glob pattern to include (e.g. "*.ts")',
          },
        },
        required: ["pattern"],
      },
    };
  }

  /**
   * 执行 grep 搜索操作。
   *
   * 流程：解析参数 -> 构造 grep 命令 -> 同步执行 -> 解码输出 -> 返回结果。
   *
   * 关键设计决策：
   * - 使用 `-rn` 参数：-r 递归搜索目录，-n 显示行号。
   *   行号对 LLM 来说至关重要，它让模型能精确定位匹配内容的位置。
   * - 使用 `-E` 启用扩展正则表达式，支持更丰富的模式语法（如 +、?、|），
   *   让 LLM 可以表达更复杂的搜索意图。
   * - `--include` 参数只在用户指定时才传入，避免对 grep 命令行造成不必要的复杂性。
   * - 使用 `outputSync()` 同步执行，因为 grep 通常是秒级操作，
   *   不需要异步处理，简化了代码逻辑。
   * - 注意：grep 没有匹配时退出码为 1，但这里不把这种情况当作错误，
   *   因为"没有匹配"本身就是有效的搜索结果。
   */
  async execute(call: ToolCall): Promise<ToolResult> {
    // LLM 传入的 arguments 是 JSON 字符串，需要手动解析
    const args = JSON.parse(call.arguments) as {
      pattern: string;
      path?: string;
      include?: string;
    };

    // 将路径解析为绝对路径，默认使用当前工作目录
    const basePath = resolve(args.path ?? ".");
    // 预编译正则表达式用于后续可能的本地处理（当前实现委托给系统 grep）
    const regex = new RegExp(args.pattern, "g");

    try {
      // 构造 grep 命令参数
      const command = new Deno.Command("grep", {
        args: [
          "-rn", // -r: 递归搜索，-n: 显示行号
          // 仅在用户指定了 include 过滤条件时才添加 --include 参数
          ...(args.include !== void 0 ? ["--include", args.include] : []),
          "-E", // 启用扩展正则表达式
          args.pattern,
          basePath,
        ],
        stdout: "piped",
        stderr: "piped",
      });

      // 同步执行 grep 命令，适合快速完成的搜索任务
      const result = command.outputSync();
      // 将 grep 的标准输出从字节流解码为字符串
      const output = new TextDecoder().decode(result.stdout);

      if (output.length === 0) {
        // 没有匹配结果不算错误（isError=false），让 LLM 知道搜索正常完成
        return {
          callId: call.callId,
          content: `No matches found for pattern: ${args.pattern}`,
          isError: false,
        };
      }

      return {
        callId: call.callId,
        // trimEnd 移除末尾多余换行，保持输出整洁
        content: output.trimEnd(),
        isError: false,
      };
    } catch (err) {
      // 捕获 grep 命令执行失败（如无效正则、目录不存在）等异常
      return {
        callId: call.callId,
        content: `Failed to grep: ${(err as Error).message}`,
        isError: true,
      };
    }
  }
}
