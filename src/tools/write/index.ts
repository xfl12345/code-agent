/**
 * Write 工具 —— 将内容写入文件，支持自动创建父目录
 *
 * 设计思路：
 * - Agent 在生成代码文件时，目标路径的父目录可能还不存在
 *   （例如首次创建 `src/utils/helper.ts` 时 `src/utils/` 目录可能不存在）。
 *   使用 `ensureDir` 自动创建缺失的目录层级，避免 Agent 需要先调用 bash mkdir 再写入，
 *   减少工具调用轮次，提升效率。
 * - 使用覆盖写入（而非追加），因为 Agent 通常需要生成完整的文件内容，
 *   追加模式会导致内容混乱。如果需要追加，Agent 可以先 read 再 write 完整内容。
 * - 返回写入的字节数，让 LLM 可以验证写入是否完整（比如对比预期长度）。
 * - 依赖 `@std/path` 的 `dirname` 提取目录路径，`@std/fs` 的 `ensureDir` 确保目录存在，
 *   这些都是 Deno 标准库，避免引入第三方依赖。
 */
import type { Tool, ToolInfo, ToolCall, ToolResult } from "../../core/tool.ts";
import { LiteralParameterType } from "../../core/tool.ts";
import { dirname } from "@std/path";
import { ensureDir } from "@std/fs/ensure-dir";

export class WriteTool implements Tool {
  /**
   * 声明工具元信息。
   * - path 和 content 都是必填参数，因为写入操作必须明确目标路径和内容。
   * - description 中明确说明"覆盖写入"和"自动创建目录"，让 LLM 知道无需额外的 mkdir 操作。
   */
  info(): ToolInfo {
    return {
      name: "write",
      description: "Write content to a file. Creates the file and any parent directories if they don't exist. Overwrites existing content.",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: LiteralParameterType.String,
            description: "Absolute or relative path to the file",
          },
          content: {
            type: LiteralParameterType.String,
            description: "The content to write",
          },
        },
        required: ["path", "content"],
      },
    };
  }

  /**
   * 执行文件写入操作。
   *
   * 流程：解析参数 -> 确保父目录存在 -> 写入文件 -> 返回结果。
   *
   * 关键设计决策：
   * - ensureDir 在写入前执行，保证无论目录层级多深都能正确创建。
   *   这是幂等操作：目录已存在时不会报错。
   * - 使用 `Deno.writeTextFile` 而非 `Deno.writeFile`，因为 Agent 处理的都是文本内容，
   *   不需要处理二进制编码问题。
   * - `content.length` 返回的是字符串的字符数（UTF-16 code units），
   *   而非精确的字节数，但作为给 LLM 的反馈已经足够。
   */
  async execute(call: ToolCall): Promise<ToolResult> {
    // LLM 传入的 arguments 是 JSON 字符串，需要手动解析
    const args = JSON.parse(call.arguments) as { path: string; content: string };

    try {
      // 先确保目标文件的父目录存在，避免写入时因目录不存在而失败
      await ensureDir(dirname(args.path));
      // 覆盖写入文件内容（如果文件已存在会被完全替换）
      await Deno.writeTextFile(args.path, args.content);

      return {
        callId: call.callId,
        // 返回写入的字符数和路径，让 LLM 可以验证操作结果
        content: `Written ${args.content.length} bytes to ${args.path}`,
        isError: false,
      };
    } catch (err) {
      // 捕获权限不足、磁盘满等异常，返回友好的错误信息
      return {
        callId: call.callId,
        content: `Failed to write file: ${(err as Error).message}`,
        isError: true,
      };
    }
  }
}
