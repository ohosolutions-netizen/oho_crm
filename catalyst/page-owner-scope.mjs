// This is only a pushdown optimization. recordPage still enforces the full
// permission, hierarchy, owner and saved-view rules on the resulting records.
export function pageOwnerWhere(params, meId, visibleIds, quote) {
  const requested = params.get('owner') || '';
  if (requested === 'mine' || params.get('filter') === 'Mine')
    return 'OwnerAppId=' + quote(meId);
  if (requested === 'unassigned')
    return "(OwnerAppId IS NULL OR OwnerAppId='')";
  if (requested && requested !== 'all')
    return visibleIds.includes(requested)
      ? 'OwnerAppId=' + quote(requested)
      : 'AppId=' + quote('__no_accessible_owner__');
  return visibleIds.length
    ? 'OwnerAppId IN (' + visibleIds.map(quote).join(',') + ')'
    : 'AppId=' + quote('__no_accessible_owner__');
}
