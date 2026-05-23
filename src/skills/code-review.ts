/**
 * Code Review Skill——代码审查能力单元
 *
 * 设计思路：
 * - 这是 OpenClaw 核心 Skill 机制的示范实现
 * - buildPrompt() 生成结构化的代码审查指引，让 LLM 按维度逐项检查
 * - tools() 只暴露文件查看和搜索工具，不给写权限——
 *   代码审查是只读操作，不应修改代码
 * - 参数支持指定审查范围（文件路径或 glob 模式）
 */
import type { Skill, SkillInfo, SkillContext } from "./types.ts";

export class CodeReviewSkill implements Skill {
  info(): SkillInfo {
    return {
      name: "code-review",
      description: "审查代码质量、安全性、性能和可维护性。支持指定文件或目录范围。",
      version: "1.0.0",
      requiredTools: ["read", "glob", "grep", "bash"],
    };
  }

  buildPrompt(context: SkillContext): string {
    // 从参数中提取审查范围
    const scope = context.args.length > 0
      ? context.args.join(" ")
      : "当前项目的所有变更文件";

    return [
      `你正在执行代码审查。审查范围：${scope}`,
      "",
      "请按以下维度逐项检查并给出评价：",
      "",
      "1. **正确性**：逻辑是否正确？边界条件是否处理？",
      "2. **安全性**：是否有注入、XSS、敏感信息泄露等风险？",
      "3. **性能**：是否有不必要的计算、内存泄漏、N+1 查询？",
      "4. **可读性**：命名是否清晰？是否有必要的注释？复杂逻辑是否有说明？",
      "5. **可维护性**：是否有硬编码？是否易于扩展？",
      "6. **测试覆盖**：是否有对应测试？测试是否覆盖关键路径？",
      "",
      "输出格式：",
      "- 每个问题标注严重程度（🔴 严重 / 🟡 建议 / 🟢 良好）",
      "- 给出具体的文件名和行号",
      "- 对每个问题提供修复建议",
    ].join("\n");
  }

  tools(): readonly string[] {
    return ["read", "glob", "grep", "bash"];
  }
}
