/**
 * Read 工具 —— 读取文件内容并返回带行号的文本
 *
 * 设计思路：
 * - LLM 理解代码需要看到完整的文件内容，而非截断的二进制数据。
 * - 输出带行号（格式：`行号\t内容`）是因为 LLM 在分析代码时需要精确引用行号，
 *   比如 "第 42 行的函数有 bug"，这种格式让模型可以准确描述位置。
 * - 支持 offset 和 limit 参数实现分页读取，避免一次性读取超大文件
 *   导致上下文窗口被撑满，影响 Agent 的推理能力。
 * - 使用 `Deno.readTextFile` 而非手动流式读取，因为工具场景下文件通常不会太大，
 *   简洁的 API 比极致的性能更重要。
 */
import type { Tool, ToolInfo, ToolCall, ToolResult } from "../../core/tool.ts";
import { LiteralParameterType } from "../../core/tool.ts";

export class ReadTool implements Tool {
  /**
   * 声明工具元信息。
   * - offset 使用 0-based 索引，与 JavaScript 的数组索引习惯保持一致，
   *   但输出时转为 1-based 行号，因为这是编辑器和人类阅读的通用惯例。
   * - limit 默认不设上限（返回所有行），这样读取小文件时无需额外传参。
   */
  info(): ToolInfo {
    return {
      name: "read",
      description: "Read the contents of a file. Returns the file content as text.",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: LiteralParameterType.String,
            description: "Absolute or relative path to the file",
          },
          offset: {
            type: LiteralParameterType.Number,
            description: "Line number to start reading from (0-based)",
          },
          limit: {
            type: LiteralParameterType.Number,
            description: "Maximum number of lines to read",
          },
        },
        required: ["path"],
      },
    };
  }

  /**
   * 执行文件读取操作。
   *
   * 流程：读取文件全文 -> 按行拆分 -> 根据 offset/limit 切片 -> 带行号格式化输出。
   *
   * 关键设计决策：
   * - 先读取全文再切片，而非流式读取。这是因为 offset/limit 需要按行操作，
   *   流式读取虽然内存效率更高，但实现复杂度也会大幅增加。
   * - 行号从 1 开始输出（而非 0），因为这是人类和编辑器的通用行号惯例。
   * - 即使文件不存在或读取失败，也返回 isError=true 而非抛异常，
   *   保证工具层面的异常不会向上传播导致 Agent 崩溃。
   */
  async execute(call: ToolCall): Promise<ToolResult> {
    // LLM 传入的 arguments 是 JSON 字符串，需要手动解析
    const args = JSON.parse(call.arguments) as { path: string; offset?: number; limit?: number };

    try {
      // 一次性读取整个文件内容为字符串
      const content = await Deno.readTextFile(args.path);
      // 按换行符拆分为行数组，便于后续按行切片
      const lines = content.split("\n");

      // offset 默认从 0 开始（即第一行），limit 默认到文件末尾
      const offset = args.offset ?? 0;
      const limit = args.limit ?? lines.length;
      // 使用 slice 实现分页：从第 offset 行开始，读取 limit 行
      const sliced = lines.slice(offset, offset + limit);

      // 带行号输出，格式为 "行号\t内容"，方便 LLM 精确定位代码位置
      const numbered: string[] = [];
      for (let i = 0; i < sliced.length; i++) {
        // 行号转为 1-based：用户看到的行号从 1 开始
        const lineNum = offset + i + 1;
        numbered.push(`${lineNum}\t${sliced[i]}`);
      }

      return {
        callId: call.callId,
        content: numbered.join("\n"),
        isError: false,
      };
    } catch (err) {
      // 捕获文件不存在、权限不足等异常，返回友好的错误信息给 LLM
      return {
        callId: call.callId,
        content: `Failed to read file: ${(err as Error).message}`,
        isError: true,
      };
    }
  }
}
