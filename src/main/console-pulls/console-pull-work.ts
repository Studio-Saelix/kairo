// Which pull requests, issue and workspace a piece of work has, as the console's last report read it.
import { consolePullWorkOf, type ConsolePullWork } from '../console-work/console-work-pull-cache'

export type { ConsolePullWork }

export const consolePullWork = (workId: string): ConsolePullWork | null => consolePullWorkOf(workId)
