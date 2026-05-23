/**
 * Edit 工具 —— 对文件执行精确的字符串替换操作
 *
 * 设计思路：
 * - 采用"精确字符串匹配 + 替换"而非"行号范围替换"，原因是：
 *   1) LLM 生成代码后文件内容可能已发生变化（如并发编辑），行号可能已经偏移。
 *   2) 字符串匹配更稳定——只要 old_string 在文件中是唯一的，就能精确替换。
 * - 强制要求 old_string 在文件中唯一（除非显式指定 replace_all），
 *   这是为了防止 LLM 意图替换某处代码时误改了文件中其他相同的代码片段。
 *   这种"显式确认"策略大大降低了误操作的风险。
 * - 提供 replace_all 选项用于批量替换场景（如全局重命名变量），
 *   但默认关闭，体现了"安全优先"的设计原则。
 * - 使用 split/join 实现 replace_all 而非 String.replaceAll，
 *   是为了兼容性和明确性——split/join 是 JavaScript 中经典的批量替换模式。
 */
import type { Tool, ToolInfo, ToolCall, ToolResult } from "../../core/tool.ts";
import { LiteralParameterType } from "../../core/tool.ts";

export class EditTool implements Tool {
  /**
   * 声明工具元信息。
   * - description 中强调 old_string 必须唯一，引导 LLM 传入足够长的匹配文本。
   * - replace_all 默认为 false，体现了"安全优先"原则：单次替换是更精确的操作。
   */
  info(): ToolInfo {
    return {
      name: "edit",
      description: "Perform exact string replacement in a file. Finds the old_string and replaces it with new_string. The old_string must be unique in the file.",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: LiteralParameterType.String,
            description: "Absolute or relative path to the file",
          },
          old_string: {
            type: LiteralParameterType.String,
            description: "The exact text to find and replace",
          },
          new_string: {
            type: LiteralParameterType.String,
            description: "The replacement text",
          },
          replace_all: {
            type: LiteralParameterType.Boolean,
            description: "If true, replace all occurrences. Default false.",
          },
        },
        required: ["path", "old_string", "new_string"],
      },
    };
  }

  /**
   * 执行文件编辑操作。
   *
   * 流程：读取文件 -> 校验 old_string 存在且唯一 -> 执行替换 -> 写回文件。
   *
   * 关键设计决策：
   * - 两阶段校验：先检查 old_string 是否存在，再检查是否唯一。
   *   这样可以返回不同的错误信息，帮助 LLM 理解失败原因并调整策略。
   * - 唯一性校验只在非 replace_all 模式下执行，因为批量替换不需要唯一性。
   * - 替换后立即写回文件，不做备份。这是 Agent 场景的权衡：
   *   Agent 通常在 Git 仓库中工作，可以用 Git 回退，不需要工具层面的备份机制。
   * - 返回替换次数，让 LLM 可以验证是否替换了正确数量的匹配项。
   */
  async execute(call: ToolCall): Promise<ToolResult> {
    // LLM 传入的 arguments 是 JSON 字符串，需要手动解析
    const args = JSON.parse(call.arguments) as {
      path: string;
      old_string: string;
      new_string: string;
      replace_all?: boolean;
    };

    try {
      // 先读取文件全文，用于后续的查找和替换
      const content = await Deno.readTextFile(args.path);

      // 第一阶段校验：old_string 必须在文件中存在
      if (!content.includes(args.old_string)) {
        return {
          callId: call.callId,
          content: `old_string not found in ${args.path}`,
          isError: true,
        };
      }

      // 第二阶段校验：在非 replace_all 模式下，old_string 必须在文件中唯一
      // 通过比较首次出现位置和最后出现位置来判断唯一性
      // 如果不唯一，返回错误信息提示 LLM 使用 replace_all 或提供更精确的匹配文本
      if (args.replace_all !== true && content.indexOf(args.old_string) !== content.lastIndexOf(args.old_string)) {
        return {
          callId: call.callId,
          content: `old_string is not unique in ${args.path}. Pass replace_all: true to replace all occurrences.`,
          isError: true,
        };
      }

      // 根据模式选择替换策略
      let newContent: string;
      if (args.replace_all === true) {
        // 批量替换：使用 split/join 模式，这是 JavaScript 中替换所有出现的经典方法
        // 比 replaceAll 更直观，且不会有正则特殊字符的转义问题
        newContent = content.split(args.old_string).join(args.new_string);
      } else {
        // 单次替换：使用 indexOf 定位 + 字符串拼接，确保只替换第一次出现的位置
        const idx = content.indexOf(args.old_string);
        newContent = content.slice(0, idx) + args.new_string + content.slice(idx + args.old_string.length);
      }

      // 将替换后的内容写回文件（覆盖写入）
      await Deno.writeTextFile(args.path, newContent);

      // 计算实际替换的次数，用于返回给 LLM
      // split 产生的段数 - 1 = 匹配次数
      const count = args.replace_all === true
        ? content.split(args.old_string).length - 1
        : 1;

      return {
        callId: call.callId,
        content: `Replaced ${count} occurrence(s) in ${args.path}`,
        isError: false,
      };
    } catch (err) {
      // 捕获文件不存在、权限不足等异常
      return {
        callId: call.callId,
        content: `Failed to edit file: ${(err as Error).message}`,
        isError: true,
      };
    }
  }
}
