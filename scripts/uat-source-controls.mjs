import assert from 'node:assert/strict'

// Exercise the actual DSH controls. In particular, opening a listbox or
// expanding a connection must not submit anything or change the selection.
export const sourceTab = (page, name) => page.getByRole('tab', { name, exact: true }).click()

export function connectionRow(region, name) {
  return region
    .getByRole('list', { name: '数据服务', exact: true })
    .getByRole('listitem')
    .filter({ has: region.page().getByText(name, { exact: true }) })
}

export async function expandConnection(row) {
  const summary = row.locator('summary[aria-label]').first()
  await summary.waitFor()
  if (!(await summary.evaluate((node) => node.parentElement.open))) await summary.click()
}

export async function connectionAction(row, name) {
  const action = row.getByRole('button', { name, exact: true })
  if (!(await action.isVisible())) await expandConnection(row)
  await action.click()
}

export const checkSwitch = (row, checked) => row.getByRole('switch', { checked }).waitFor()

export async function blockSource(region, name) {
  await region.getByRole('button', { name: /^(屏蔽指定来源|添加屏蔽来源)$/ }).click()
  const picker = region.page().getByRole('dialog', { name: '屏蔽指定来源', exact: true })
  await picker.getByRole('checkbox', { name, exact: true }).check()
  await picker.getByRole('button', { name: '屏蔽' + name, exact: true }).click()
  await picker.waitFor({ state: 'hidden' })
  await region.getByRole('button', { name: '解除屏蔽' + name, exact: true }).waitFor()
}

export async function switchSource(row, enabled) {
  await checkSwitch(row, !enabled)
  await row.getByRole('switch').click()
  await checkSwitch(row, enabled)
}

async function openList(field) {
  await field.click()
  const id = await field.getAttribute('aria-controls')
  assert.ok(id)
  const list = field.page().locator('[role="listbox"][id="' + id + '"]')
  await list.waitFor()
  return list
}

export async function optionValues(field) {
  const list = await openList(field)
  const values = await list
    .getByRole('option')
    .evaluateAll((items) => items.map((item) => item.dataset.value))
  await field.press('Escape')
  await list.waitFor({ state: 'hidden' })
  return values
}

export async function selectSetting(field, value) {
  const list = await openList(field)
  const option =
    value instanceof RegExp
      ? list.getByRole('option', { name: value, disabled: false }).first()
      : list.locator('[role="option"][data-value="' + value + '"]')
  await option.waitFor()
  assert.notEqual(await option.getAttribute('aria-disabled'), 'true')
  await option.click()
  await list.waitFor({ state: 'hidden' })
}

export async function choosePrimary(scope, pattern) {
  const fields = scope.getByRole('combobox', { name: '主用', exact: true })
  await fields.first().waitFor()
  for (const field of await fields.all()) {
    if (!(await field.isEnabled())) continue
    const list = await openList(field)
    const option = list.getByRole('option', { name: pattern, disabled: false }).first()
    if (await option.count()) {
      await option.click()
      await list.waitFor({ state: 'hidden' })
      return field
    }
    await field.press('Escape')
    await list.waitFor({ state: 'hidden' })
  }
  assert.fail('没有可用的主用来源 ' + pattern)
}

// Opening a coverage cell is read-only. Use the visible market and capability
// labels here so a switched column or a wrong detail panel fails the replay.
export async function openCoverage(region, market, capability) {
  const name = market + ' · ' + capability
  const cell = region.getByRole('button', { name, exact: true })
  await cell.waitFor()
  if ((await cell.getAttribute('aria-expanded')) !== 'true') await cell.click()
  const panel = region.getByRole('region', { name: name + '的来源', exact: true })
  await panel.waitFor()
  assert.equal(
    await cell.getAttribute('aria-controls'),
    await panel.locator('..').getAttribute('id'),
  )
  return panel
}
