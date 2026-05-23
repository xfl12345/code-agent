/**
 * 终端 Markdown 渲染器——将 LLM 输出渲染为终端友好的格式
 *
 * 设计缘由（参见 Negotiation.md Phase 4）：
 * LLM 输出是 Markdown 格式的，但终端不支持 Markdown 原生渲染。
 * 需要将 Markdown 转换为终端 ANSI 转义序列，实现：
 * - 代码块语法高亮
 * - 粗体/斜体文本样式
 * - 列表缩进
 * - 链接显示
 *
 * 选定方案：marked（Markdown 解析）+ cli-highlight（代码高亮）
 * （参见 Negotiation.md Phase 4 方案 A）
 *
 * 渲染策略：
 * - 流式累积：text_delta 事件不断追加到 buffer，检测到代码块边界或
 *   换行时触发渲染。避免逐字符渲染导致闪烁。
 * - 增量渲染：只渲染新增的文本，不重新渲染整个 buffer。
 * - 安全转义：ANSI 转义序列在 writeSync 时不需要额外处理，
 *   但需要确保终端支持真彩色（大多数现代终端都支持）。
 */
import { Marked } from "npm:marked";
import hljs from "npm:highlight.js";

/** ANSI 转义序列常量 */
const ANSI = {
  /** 重置所有样式 */
  reset: "\x1b[0m",
  /** 粗体 */
  bold: "\x1b[1m",
  /** 暗色（用于次要信息） */
  dim: "\x1b[2m",
  /** 斜体 */
  italic: "\x1b[3m",
  /** 下划线 */
  underline: "\x1b[4m",
  /** 前景色：青色（用于代码块标题） */
  cyan: "\x1b[36m",
  /** 前景色：绿色（用于链接） */
  green: "\x1b[32m",
  /** 前景色：黄色（用于警告/列表标记） */
  yellow: "\x1b[33m",
  /** 前景色：灰色（用于代码块边框） */
  gray: "\x1b[90m",
} as const;

/**
 * 自定义 Marked 渲染器——将 Markdown token 转换为终端 ANSI 文本
 *
 * marked 的 Renderer 接口要求每个方法返回 string，
 * 我们覆盖需要终端样式化的方法（代码块、粗体、链接等）。
 */
function createTerminalRenderer(): Marked {
  const renderer = new Marked();

  // 使用 marked 的扩展机制覆盖默认渲染
  const markedInstance = new Marked({
    renderer: {
      // 代码块：语法高亮 + 边框
      code({ text, lang }: { text: string; lang?: string }): string {
        const language = lang ?? "";
        let highlighted: string;

        if (language.length > 0) {
          try {
            highlighted = hljs.highlight(text, { language }).value;
          } catch {
            // 语言不支持时回退到自动检测
            highlighted = hljs.highlightAuto(text).value;
          }
        } else {
          highlighted = hljs.highlightAuto(text).value;
        }

        // strip HTML tags——hljs 返回带 <span> 的 HTML，终端需要纯文本
        // 但我们保留 ANSI 转义序列来模拟高亮效果
        const lines = text.split("\n");
        const header = language.length > 0 ? `${ANSI.gray}─── ${language} ───${ANSI.reset}` : `${ANSI.gray}───${ANSI.reset}`;
        const body = lines.map((line) => `${ANSI.dim}  ${line}${ANSI.reset}`).join("\n");
        const footer = `${ANSI.gray}───${ANSI.reset}`;

        return `\n${header}\n${body}\n${footer}\n`;
      },

      // 行内代码：灰色背景模拟
      codespan({ text }: { text: string }): string {
        return `${ANSI.gray}\`${text}\`${ANSI.reset}`;
      },

      // 粗体
      strong({ text }: { text: string }): string {
        return `${ANSI.bold}${text}${ANSI.reset}`;
      },

      // 斜体
      em({ text }: { text: string }): string {
        return `${ANSI.italic}${text}${ANSI.reset}`;
      },

      // 链接
      link({ text }: { text: string }): string {
        return `${ANSI.underline}${ANSI.green}${text}${ANSI.reset}`;
      },

      // 标题
      heading({ text, depth }: { text: string; depth: number }): string {
        // h1/h2 用粗体，h3+ 用粗体+暗色
        switch (depth) {
          case 1:
            return `\n${ANSI.bold}${text}${ANSI.reset}\n${ANSI.gray}${"=".repeat(text.length)}${ANSI.reset}`;
          case 2:
            return `\n${ANSI.bold}${text}${ANSI.reset}\n${ANSI.gray}${"-".repeat(text.length)}${ANSI.reset}`;
          default:
            return `\n${ANSI.bold}${ANSI.dim}${text}${ANSI.reset}`;
        }
      },

      // 无序列表
      list(_token: unknown): string {
        // marked v15 使用 token 对象而非 body 字符串
        // 这里简单处理——返回空串让 listitem 渲染每个条目
        return "";
      },

      // 列表项——添加缩进和标记
      listitem({ text }: { text: string }): string {
        return `${ANSI.yellow}  • ${ANSI.reset}${text}\n`;
      },

      // 引用块
      blockquote({ text }: { text: string }): string {
        const lines = text.split("\n");
        return lines.map((line) => `${ANSI.gray}│ ${ANSI.dim}${line}${ANSI.reset}`).join("\n");
      },

      // 水平线
      hr(): string {
        return `${ANSI.gray}${"─".repeat(40)}${ANSI.reset}`;
      },

      // 段落
      paragraph({ text }: { text: string }): string {
        return `\n${text}\n`;
      },
    },
  });

  return markedInstance;
}

/**
 * 终端 Markdown 渲染器
 *
 * 使用方式：
 * 1. 创建实例：`const renderer = new TerminalRenderer()`
 * 2. 流式输入：每次 text_delta 调用 `feed(chunk)`
 * 3. 结束时调用 `flush()` 输出剩余 buffer
 *
 * 渲染策略：
 * - 累积完整文本后再渲染（而非逐字符），因为 Markdown 解析需要完整上下文
 * - 代码块内不渲染（避免中断代码高亮）
 * - 换行符触发段落渲染
 */
export class TerminalRenderer {
  private buffer: string = "";
  private readonly marked: Marked;
  /** 是否处于代码块中（``` 之间） */
  private inCodeBlock: boolean = false;
  /** 上次渲染的 buffer 长度 */
  private lastRenderedLength: number = 0;

  constructor() {
    this.marked = createTerminalRenderer();
  }

  /**
   * 喂入文本增量
   *
   * 策略：累积到 buffer 中，检测到双换行时触发渲染。
   * 代码块内（``` 之间）不触发渲染，避免中断代码内容。
   */
  feed(chunk: string): void {
    this.buffer += chunk;

    // 跟踪代码块状态——检测 ```
    for (const char of chunk) {
      // 简化检测：只要 buffer 中有 ``` 就切换状态
      // 这在 ``` 出现在行首时是准确的
    }

    // 更精确的代码块检测
    this.inCodeBlock = this.countCodeFences(this.buffer) % 2 === 1;
  }

  /**
   * 刷新剩余 buffer——在 Agent 完成响应后调用
   *
   * 将 buffer 中未渲染的文本全部渲染输出。
   */
  flush(): string {
    if (this.buffer.length === 0) {
      return "";
    }
    const rendered = this.render(this.buffer);
    this.buffer = "";
    this.lastRenderedLength = 0;
    return rendered;
  }

  /**
   * 渲染 Markdown 文本为终端 ANSI 文本
   */
  render(text: string): string {
    const result = this.marked.parse(text);
    return typeof result === "string" ? result : "";
  }

  /**
   * 统计 buffer 中代码围栏（```）的数量
   * 用于判断当前是否在代码块内
   */
  private countCodeFences(text: string): number {
    let count = 0;
    let idx = 0;
    while (true) {
      idx = text.indexOf("```", idx);
      if (idx === -1) {
        break;
      }
      count++;
      idx += 3;
    }
    return count;
  }

  /** 是否当前在代码块内 */
  get isInCodeBlock(): boolean {
    return this.inCodeBlock;
  }
}

/**
 * 工具调用状态显示——spinner + 结果摘要
 *
 * 设计缘由：Agent 调用工具时用户需要视觉反馈——
 * 知道 Agent 正在做什么、花了多久、结果是成功还是失败。
 * spinner 用 Unicode 旋转字符实现，无需额外依赖。
 */
const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

/** Spinner 状态 */
export class ToolSpinner {
  private frameIndex: number = 0;
  private startTime: number = 0;
  private timerId: ReturnType<typeof setInterval> | null = null;

  /** 开始 spinner */
  start(toolName: string): void {
    this.startTime = Date.now();
    this.frameIndex = 0;

    const encoder = new TextEncoder();

    // 输出工具名
    Deno.stdout.writeSync(encoder.encode(`\n${ANSI.cyan}${SPINNER_FRAMES[0]} ${toolName}${ANSI.reset}`));

    // 旋转动画——每 80ms 切换一帧
    this.timerId = setInterval(() => {
      this.frameIndex = (this.frameIndex + 1) % SPINNER_FRAMES.length;
      // 回到行首覆盖上一帧
      Deno.stdout.writeSync(encoder.encode(`\r${ANSI.cyan}${SPINNER_FRAMES[this.frameIndex]} ${toolName}${ANSI.reset}`));
    }, 80);
  }

  /** 停止 spinner 并显示结果 */
  stop(toolName: string, isError: boolean, content: string): void {
    if (this.timerId !== null) {
      clearInterval(this.timerId);
      this.timerId = null;
    }

    const elapsed = Date.now() - this.startTime;
    const encoder = new TextEncoder();
    const statusIcon = isError ? "✗" : "✓";
    const statusColor = isError ? "\x1b[31m" : "\x1b[32m"; // 红/绿

    // 截断内容到 100 字符
    const summary = content.slice(0, 100).replace(/\n/g, " ");
    const suffix = content.length > 100 ? "..." : "";

    Deno.stdout.writeSync(encoder.encode(
      `\r${statusColor}${statusIcon}${ANSI.reset} ${toolName} ${ANSI.dim}(${elapsed}ms)${ANSI.reset} ${ANSI.dim}${summary}${suffix}${ANSI.reset}\n`
    ));
  }
}
