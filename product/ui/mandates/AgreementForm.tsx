import { Select } from '../shared/Select.js'
import { FieldGroup } from '../shared/FieldGroup.js'
import form from '../Form.module.css'
import { ContactRuleEditor } from './ContactRuleEditor.js'
import css from '../Query.module.css'
import type { MandateController } from './useMandates.js'
export function AgreementForm({
  model,
  externalActions = false,
}: {
  model: MandateController
  externalActions?: boolean
}) {
  const {
    busy,
    command,
    goal,
    setGoal,
    note,
    setNote,
    reminder,
    setReminder,
    reminderTime,
    setReminderTime,
    setEditing,
  } = model
  return (
    <form
      id="huohuo-mandate-agreement"
      className={css.editForm}
      onSubmit={(e) => {
        e.preventDefault()
        void command('revise')
      }}
    >
      <p className={css.note}>
        提醒统一按「提醒方式」中的总开关、渠道和静默时间发送，这里只调整研究与联系条件。
      </p>
      <FieldGroup title="研究内容">
        <label>
          研究目标
          <textarea
            required
            maxLength={4000}
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
          />
        </label>
        <label>
          联系与研究约定
          <textarea
            required
            maxLength={1000}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </label>
      </FieldGroup>
      <FieldGroup title="资料与联系规则">
        <label>
          研究资料
          <Select value={model.operation} onChange={(e) => model.setOperation(e.target.value)}>
            {!['market_quote', 'market_technical', 'news', 'market_brief'].includes(
              model.current?.revision.scope.operation || '',
            ) && <option value={model.current?.revision.scope.operation}>保留当前研究范围</option>}
            <option value="market_quote">行情与量价指标</option>
            <option value="market_technical">日线技术指标</option>
            <option value="news">相关新闻</option>
            <option value="market_brief">盘前 / 盘后简报</option>
          </Select>
        </label>
        {model.operation === 'market_brief' && (
          <label>
            简报时段
            <Select
              value={model.briefPeriod}
              onChange={(e) => model.setBriefPeriod(e.target.value)}
            >
              <option value="pre">盘前</option>
              <option value="post">盘后</option>
            </Select>
          </label>
        )}
        {model.current?.rule_read_only ? (
          <p>{model.current.contact_rule_description}（只读）</p>
        ) : (
          <ContactRuleEditor
            value={model.contactRule}
            change={model.setContactRule}
            operation={model.operation}
          />
        )}
      </FieldGroup>
      <p className={css.note}>保存后产生新版本，旧研究资格将撤销。研究对象保持不变。</p>
      {!externalActions && (
        <div className={form.actions}>
          <button className={css.button} data-variant="primary" disabled={busy}>
            确认保存
          </button>
          <button type="button" className={css.textButton} onClick={() => setEditing(false)}>
            取消修改
          </button>
        </div>
      )}
    </form>
  )
}
