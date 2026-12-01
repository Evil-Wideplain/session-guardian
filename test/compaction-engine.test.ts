/**
 * 压缩后端的检索能力判据：检查点正文必须与部署里真实挂载的工具一致。
 *
 * 用例走行为断言（`buildCheckpoint()` 的产物），不直接戳私有判据：正文才是
 * 写进模型上下文的东西，也是「工具明明挂着、检查点却说没有」这个 bug 出问题
 * 的地方。构造最小假上下文即可运行，不需要真实 host。
 */

import { describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { RetrievalCompactionEngine } from '../src/application/compaction-engine.ts'
import type { CheckpointInput } from '../src/domain/checkpoint.ts'
import type { ContentBlock, ToolsService } from '../src/types.ts'

/** 一处普通的被遮蔽区间。 */
const INPUT: CheckpointInput = { sessionId: 's-1', start: 12, end: 87, shadowedTokens: 18_400 }

/** 检索工具在场时正文里的标志句。 */
const RETRIEVAL_MARKER = 'To retrieve them, call session_event_search'

/** 检索工具不在场时正文里的标志句。 */
const NO_RETRIEVAL_MARKER = 'No history-search tool is mounted'

/**
 * 造一个只提供 `get` 的工具表；`names` 之外的查询返回 undefined。
 * @param names - 已注册的工具名。
 * @returns 工具表切片。
 */
function buildTools(names: readonly string[]): ToolsService {
  return {
    register: () => () => {},
    get: (name: string) => names.includes(name) ? { name } : undefined,
  }
}

/**
 * 造一个最小上下文：`ctx.get` 按 cordis 的免注入契约返回服务。
 * @param tools - 工具表；undefined 表示部署里没有工具服务。
 * @param warnings - 收集 warn 输出。
 * @param failGet - 让 `ctx.get` 抛错，模拟服务代理异常。
 * @returns 假上下文。
 */
function buildContext(tools: ToolsService | undefined, warnings: string[], failGet = false): Context {
  return {
    get: (name: string): unknown => {
      if (failGet) throw new Error('service proxy exploded')
      return name === 'tools' ? tools : undefined
    },
    logger: { warn: (message: string) => warnings.push(message) },
  } as unknown as Context
}

/** 把受保护的正文扩展点暴露出来，供行为断言使用。 */
class ProbeEngine extends RetrievalCompactionEngine {
  /**
   * 用固定输入构造一次检查点正文。
   * @returns 正文内容块。
   */
  checkpoint(): readonly ContentBlock[] {
    return this.buildCheckpoint(INPUT)
  }
}

/**
 * 用给定上下文造引擎并取一次正文。
 * @param ctx - 假上下文。
 * @returns 拼好的正文文本。
 */
function checkpointText(ctx: Context): string {
  return new ProbeEngine(ctx, {}).checkpoint().map(block => block.text ?? '').join('')
}

describe('RetrievalCompactionEngine 的检索能力判据', () => {
  it('检索工具挂载时，检查点点名 session_event_search', () => {
    const text = checkpointText(buildContext(buildTools(['session_event_search']), []))
    expect(text).toContain(RETRIEVAL_MARKER)
    expect(text).not.toContain(NO_RETRIEVAL_MARKER)
  })

  it('工具服务不在场时，检查点写「没有检索工具」', () => {
    const text = checkpointText(buildContext(undefined, []))
    expect(text).toContain(NO_RETRIEVAL_MARKER)
    expect(text).not.toContain(RETRIEVAL_MARKER)
  })

  it('工具服务在场但没注册该工具时，检查点写「没有检索工具」', () => {
    const text = checkpointText(buildContext(buildTools([]), []))
    expect(text).toContain(NO_RETRIEVAL_MARKER)
    expect(text).not.toContain(RETRIEVAL_MARKER)
  })

  it('读工具表失败时仍产出检查点，并留下带原因的 warn', () => {
    const warnings: string[] = []
    const text = checkpointText(buildContext(undefined, warnings, true))
    expect(text).toContain(NO_RETRIEVAL_MARKER)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('service proxy exploded')
  })
})
