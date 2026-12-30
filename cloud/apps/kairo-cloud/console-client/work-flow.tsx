import type { ReactNode } from 'react'
import { useConsole, type ConsoleData, type WorkEntry } from './console-data.js'
import { Glyph } from './console-icons.js'
import { agentName, formatSpan } from './console-text.js'
import { botName, isInLine, tasksOf, workState } from './work-data.js'
import { STAGES, stageOf } from './work-stages.js'
import { sinceChange } from './work-story.js'

const ROW = 84
const NODE_HALF = 34
const COLUMN = 100

type Node = Readonly<{ entry: WorkEntry; key: string; who: string }>

function nodesOf(data: ConsoleData, entry: WorkEntry): Node[] {
  const who = ({ machineId, botId }: WorkEntry): string =>
    botId === undefined ? '' : (botName(data, machineId, botId) ?? 'A bot')
  const tasks = tasksOf(data, entry)
  if (tasks.length > 0) {
    return tasks.map((task) => ({ entry: task, key: task.id, who: who(task) }))
  }
  const { steps = [] } = entry
  if (steps.length === 0) {
    return [{ entry, key: entry.id, who: who(entry) }]
  }
  return steps.map((step, index) => ({
    // A worker has no record of its own: it reads as its bot's work, with its own title and state.
    entry: {
      ...entry,
      id: `${entry.id}/${index}`,
      title: step.title ?? 'Untitled step',
      state: step.state
    },
    key: `${entry.id}/${index}`,
    who:
      step.agent === undefined
        ? `Worker of ${who(entry)}`
        : `Worker of ${who(entry)}, ${agentName(step.agent)}`
  }))
}

type Column = Readonly<{ heading: string; nodes: readonly Node[] }>

/** One column for each stage. Where a step has none, each step one column after the last it comes after. */
function columnsOf(nodes: readonly Node[]): Column[] {
  const byStage = STAGES.map((heading, stage) => ({
    heading,
    nodes: nodes.filter(({ entry }) => stageOf(entry) === stage)
  }))
  if (nodes.every(({ entry }) => stageOf(entry) !== undefined)) {
    return byStage.filter((column) => column.nodes.length > 0)
  }
  const depths = new Map<string, number>()
  const depthOf = (node: Node, seen: readonly string[]): number => {
    const known = depths.get(node.key)
    if (known !== undefined || seen.includes(node.key)) {
      return known ?? 0
    }
    const before = nodes.filter((other) => node.entry.after?.includes(other.key))
    const depth = Math.max(-1, ...before.map((other) => depthOf(other, [...seen, node.key]))) + 1
    depths.set(node.key, depth)
    return depth
  }
  const columns: Node[][] = []
  for (const node of nodes) {
    ;(columns[depthOf(node, [])] ??= []).push(node)
  }
  return columns.map((column, index) => {
    // A stage is named only where all of it is in this one column.
    const whole = byStage.find(
      (stage) =>
        stage.nodes.length === column.length && column.every((node) => stage.nodes.includes(node))
    )
    return { heading: whole?.heading ?? `Step ${index + 1}`, nodes: column }
  })
}

function FlowNode({ node }: { node: Node }): ReactNode {
  const { data } = useConsole()
  const { entry, who } = node
  const { tone, word } = workState(data, entry)
  const isMoving = tone !== 'done' && tone !== 'todo'
  return (
    <span className={`flow-node ${tone}`}>
      <span>
        <Glyph tone={tone} />
        {word}
        {isMoving && `, ${formatSpan(sinceChange(entry))}`}
      </span>
      <strong>{entry.title}</strong>
      {who !== '' && <small>{who}</small>}
    </span>
  )
}

/** The way through the work: what comes after what, and where it stands. A list on a phone. */
export function WorkFlow({ entry }: { entry: WorkEntry }): ReactNode {
  const { data } = useConsole()
  const columns = columnsOf(nodesOf(data, entry))
  const isUnderWay = (step: WorkEntry): boolean => step.state !== 'planned' && !isInLine(data, step)
  const rows = Math.max(...columns.map(({ nodes }) => nodes.length))
  const height = rows * ROW
  const middleOf = (column: readonly Node[], index: number): number =>
    (index + 0.5) * ROW + ((rows - column.length) * ROW) / 2
  const placed = columns.flatMap(({ nodes }, x) =>
    nodes.map((node, y) => ({ node, x, middle: middleOf(nodes, y) }))
  )
  const lines = placed.flatMap((to) =>
    placed
      .filter(({ node, x }) => x < to.x && to.node.entry.after?.includes(node.key))
      .map((from) => {
        const start = (from.x + 1) * COLUMN - 5
        const end = to.x * COLUMN + 5
        const bend = (start + end) / 2
        return {
          key: `${from.node.key}>${to.node.key}`,
          path: `M${start} ${from.middle}C${bend} ${from.middle} ${bend} ${to.middle} ${end} ${to.middle}`,
          isPassed: from.node.entry.state === 'done' && isUnderWay(to.node.entry)
        }
      })
  )
  return (
    <>
      <div className="flow-wide" aria-hidden="true">
        <div
          className="flow-head"
          style={{ gridTemplateColumns: `repeat(${columns.length}, 1fr)` }}
        >
          {columns.map(({ heading }) => (
            <span key={heading}>{heading}</span>
          ))}
        </div>
        <div className="flow-body" style={{ height }}>
          <svg viewBox={`0 0 ${columns.length * COLUMN} ${height}`} preserveAspectRatio="none">
            {lines.map(({ key, path, isPassed }) => (
              <path key={key} d={path} className={isPassed ? 'passed' : undefined} />
            ))}
          </svg>
          {placed.map(({ node, x, middle }) => (
            <div
              key={node.key}
              style={{
                left: `calc(${(x / columns.length) * 100}% + ${5 / columns.length}%)`,
                width: `${90 / columns.length}%`,
                top: middle - NODE_HALF
              }}
            >
              <FlowNode node={node} />
            </div>
          ))}
        </div>
      </div>
      <ol className="flow-narrow">
        {columns.map(({ heading, nodes }) => (
          <li
            key={heading}
            className={
              nodes.every(({ entry: step }) => step.state === 'done')
                ? 'passed'
                : nodes.some(({ entry: step }) => isUnderWay(step))
                  ? 'here'
                  : undefined
            }
          >
            <h3>
              {heading}
              {nodes.length > 1 && <small>{nodes.length} side by side</small>}
            </h3>
            <div>
              {nodes.map((node) => (
                <FlowNode key={node.key} node={node} />
              ))}
            </div>
          </li>
        ))}
      </ol>
    </>
  )
}
