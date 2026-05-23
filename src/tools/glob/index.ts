/**
 * Glob 工具 —— 基于 glob 模式搜索文件路径
 *
 * 设计思路：
 * - Agent 需要在项目目录中快速定位文件（如"找到所有 TypeScript 文件"），
 *   glob 模式是开发者最熟悉的文件匹配语法，学习成本最低。
 * - 使用 `@std/fs/expandGlob` 而非手写递归遍历，因为标准库的实现
 *   已经处理了符号链接、权限错误等边界情况，更加健壮。
 * - 返回完整路径而非相对路径，让 LLM 可以直接用返回的路径调用 read/write 等工具，
 *   无需再拼接路径。
 * - 没有匹配时返回提示信息而非空字符串，避免 LLM 认为工具调用出错。
 */
import type { Tool, ToolInfo, ToolCall, ToolResult } from "../../core/tool.ts";
import { LiteralParameterType } from "../../core/tool.ts";
import { expandGlob } from "@std/fs/expand-glob";
import { resolve } from "@std/path";

export class GlobTool implements Tool {
  /**
   * 声明工具元信息。
   * - pattern 是必填的，glob 搜索必须有匹配模式。
   * - path 可选，默认使用当前工作目录，让简单场景（搜索当前目录）更便捷。
   * - description 中给出具体的 glob 模式示例，帮助 LLM 生成正确的模式字符串。
   */
  info(): ToolInfo {
    return {
      name: "glob",
      description: "Find files matching a glob pattern. Returns matching file paths.",
      parameters: {
        type: "object",
        properties: {
          pattern: {
            type: LiteralParameterType.String,
            description: "Glob pattern to match (e.g. '**/*.ts', 'src/**/*.tsx')",
          },
          path: {
            type: LiteralParameterType.String,
            description: "Base directory to search from (default: current directory)",
          },
        },
        required: ["pattern"],
      },
    };
  }

  /**
   * 执行 glob 文件搜索。
   *
   * 流程：解析参数 -> 确定搜索根目录 -> 使用 expandGlob 遍历 -> 收集匹配路径 -> 返回结果。
   *
   * 关键设计决策：
   * - 使用 `resolve()` 将相对路径转为绝对路径，确保输出结果在不同上下文中都可使用。
   * - `expandGlob` 是异步迭代器，使用 for await 遍历，适合处理大型项目中的大量文件。
   * - 无匹配时返回友好提示，而非空字符串或错误，让 LLM 知道搜索正常完成只是没有结果。
   * - 匹配结果用换行符连接，每行一个路径，格式简洁便于 LLM 解析。
   */
  async execute(call: ToolCall): Promise<ToolResult> {
    // LLM 传入的 arguments 是 JSON 字符串，需要手动解析
    const args = JSON.parse(call.arguments) as { pattern: string; path?: string };
    // 将路径解析为绝对路径，默认使用当前工作目录
    const basePath = resolve(args.path ?? ".");

    try {
      // 使用标准库的 expandGlob 进行 glob 模式匹配
      // 异步迭代器模式，适合扫描大型目录树
      const matches: string[] = [];
      for await (const entry of expandGlob(args.pattern, { root: basePath })) {
        matches.push(entry.path);
      }

      return {
        callId: call.callId,
        // 有匹配结果时返回路径列表，无匹配时返回提示信息
        // 注意：无匹配不算错误（isError=false），因为搜索本身就是有效的操作
        content: matches.length > 0
          ? matches.join("\n")
          : `No files matched pattern: ${args.pattern}`,
        isError: false,
      };
    } catch (err) {
      // 捕获无效的 glob 模式、目录不存在等异常
      return {
        callId: call.callId,
        content: `Failed to glob: ${(err as Error).message}`,
        isError: true,
      };
    }
  }
}
