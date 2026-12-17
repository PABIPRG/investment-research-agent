import { useId, useState, useRef, useLayoutEffect } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { DetailPanel } from '../DetailPanel.js'
import { StatusTag } from '../shared/StatusTag.js'
import type { Strategy } from './model.js'
import type { StrategyInventoryItem } from './strategy-progress.js'
import { parentIds, ruleChange, type StrategyFamily } from './strategy-family.js'
import css from './StrategyFamilyTree.module.css'
import page from './Strategy.module.css'

type Tree = {
  family: StrategyFamily
  current: Strategy
  generated: string[]
  items: StrategyInventoryItem[]
  open: (id: string) => void
}

function Branch({
  node,
  parent,
  depth,
  tree,
}: {
  node: Strategy
  parent?: Strategy
  depth: number
  tree: Tree
}) {
  const { family, items, current, open } = tree
  const children = family.children.get(node.id) ?? []
  const [expanded, setExpanded] = useState(depth < 2 || family.lineage.has(node.id))
  const branchId = useId()
  const item = items.find((i) => i.strategy.id === node.id)!
  const focused = node.id === current.id
  const generated = tree.generated.includes(node.id)
  const relatives = parentIds(node).filter((id) => id !== parent?.id && id !== node.id)
  const name = (s: Strategy) =>
    s.id === current.id ? (
      <strong>{s.name}</strong>
    ) : (
      <button type="button" className={css.name} onClick={() => open(s.id)}>
        {s.name}
      </button>
    )
  return (
    <li
      className={css.branch}
      data-family-id={node.id}
      data-generated={generated || undefined}
      data-deep={depth >= 4 || undefined}
    >
      <div className={css.relative} aria-current={focused || undefined}>
        <div className={css.rule}>
          {name(node)}
          {depth >= 4 && parent && <p>来自{parent.name}</p>}
          {parent && <p>{ruleChange(parent, node)}</p>}
          {relatives.map((id) => {
            const source = family.records.get(id)
            return (
              <p key={id}>{source ? <>另一条来源为 {name(source)}</> : '原策略当前不可用。'}</p>
            )
          })}
          {depth > 0 && children.length > 0 && (
            <button
              className={css.toggle}
              type="button"
              aria-controls={branchId}
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? '收起下一代' : `展开下一代（${children.length}）`}
            </button>
          )}
        </div>
        <div className={css.status}>
          <span>
            {!parent && !family.missingParent && !family.incomplete && '原策略 · '}
            {item.stateLabel}
          </span>
          {generated && <StatusTag tone="active">本次生成</StatusTag>}
          {item.riskWarning && <StatusTag tone="warn">风险警示</StatusTag>}
        </div>
      </div>
      {children.length > 0 && (
        <ul className={css.branches} id={branchId} hidden={!expanded}>
          {expanded &&
            children.map((s) => (
              <Branch key={s.id} node={s} parent={node} tree={tree} depth={depth + 1} />
            ))}
        </ul>
      )}
    </li>
  )
}

export function StrategyFamilyTree({ close, ...tree }: Tree & { close: () => void }) {
  const root = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    root.current?.querySelector('[data-generated]')?.scrollIntoView({ block: 'nearest' })
  }, [])
  return (
    <DetailPanel
      title="策略家族树"
      returnTo={tree.current.name}
      close={close}
      deferReminders
      footer={
        <Button variant="outline" className={page.mobileReturn} onClick={close}>
          <span className={css.returnName}>返回{tree.current.name}</span>
        </Button>
      }
    >
      <div ref={root} className={css.tree}>
        <ul className={css.roots}>
          <Branch node={tree.family.root} tree={tree} depth={0} />
        </ul>
        {tree.family.incomplete && <p>部分来源记录不完整，已省略重复的关联。</p>}
        <p>每条新策略都要单独回测、单独跟踪，原策略的历史收益不会算到它们身上。</p>
      </div>
    </DetailPanel>
  )
}
