// release-please names a component branch with a --components-- suffix even when the tag omits the
// component. Accept that exact generated shape, not arbitrary lookalikes.
export function releaseBranchFor(targetBranch) {
  return `release-please--branches--${targetBranch}`
}

export function isReleaseBranchFor(branch, targetBranch) {
  if (typeof branch !== 'string') {
    return false
  }
  const root = releaseBranchFor(targetBranch)
  if (branch === root) {
    return true
  }
  const prefix = `${root}--components--`
  if (!branch.startsWith(prefix)) {
    return false
  }
  const component = branch.slice(prefix.length)
  return component.length > 0 && /^[A-Za-z0-9._-]+$/.test(component)
}
