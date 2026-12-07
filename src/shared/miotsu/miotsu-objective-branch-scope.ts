/** Miotsu pins `refs/heads/x`; Kairo's worktree, Git branch and Run use `x`. */
export function localMiotsuWorkBranch(branch: string): string {
  return branch.startsWith('refs/heads/') ? branch.slice('refs/heads/'.length) : branch
}

/** A work branch must be a safe git ref name and must not be the mapped base branch itself. */
export function isMiotsuWorkBranch(branch: string, baseBranch: string): boolean {
  if (branch.length === 0 || branch.length > 200 || branch === baseBranch) {
    return false
  }
  if (
    branch.startsWith('-') ||
    branch.startsWith('/') ||
    branch.endsWith('/') ||
    branch.endsWith('.') ||
    branch.endsWith('.lock') ||
    branch.includes('..') ||
    branch.includes('@{') ||
    /[\s~^:?*[\\]/.test(branch) ||
    [...branch].some((character) => {
      const code = character.charCodeAt(0)
      return code < 0x20 || code === 0x7f
    })
  ) {
    return false
  }
  return true
}
