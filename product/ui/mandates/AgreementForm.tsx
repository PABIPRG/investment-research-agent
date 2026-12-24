import { Select } from '../shared/Select.js'
import { FieldGroup } from '../shared/FieldGroup.js'
import form from '../Form.module.css'
import { ContactRuleEditor } from './ContactRuleEditor.js'
import { IndexPointEditor } from './IndexPointEditor.js'
import { isIndexScope } from '../../index-alert.js'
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
  const index = isIndexScope(model.current?.revision.scope)
  return (
    <form
      id="huohuo-mandate-agreement"
      className={css.editForm}
      onSubmit={(e) => {
        e.preventDefault()
        void command('revise')
      }}
    >
      <p className={css.note}>通知渠道与静默时间可在「提醒方式」设置。</p>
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
        {index ? (
          <p>盘中指数点位 · 交易时段每分钟检查</p>
        ) : (
          <>
            <label>
              研究资料
              <Select value={model.operation} onChange={(e) => model.setOperation(e.target.value)}>
                {![
                  'market_quote',
                  'market_technical',
                  'news',
                  'announcements',
                  'market_brief',
                ].includes(model.current?.revision.scope.operation || '') && (
                  <option value={model.current?.revision.scope.operation}>保留当前研究范围</option>
                )}
                <option value="market_quote">行情与量价指标</option>
                <option value="market_technical">日线技术指标</option>
                <option value="news">相关新闻</option>
                {model.current?.revision.scope.entity_id?.startsWith('SEC:CN:A:') &&
                  ['SSE', 'SZSE'].includes(model.current.revision.scope.exchange || '') && (
                    <option value="announcements">公司公告</option>
                  )}
                <option value="market_brief">盘前 / 盘后简报</option>
              </Select>
            </label>
            {model.operation === 'announcements' && (
              <p className={css.note}>
                核对近 30 日的公告标题、发布时间和原文链接。相同公告只记一次，正文内容需另行查阅。
              </p>
            )}
          </>
        )}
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
        ) : index ? (
          <IndexPointEditor value={model.contactRule} change={model.setContactRule} />
        ) : (
          <ContactRuleEditor
            value={model.contactRule}
            change={model.setContactRule}
            operation={model.operation}
          />
        )}
      </FieldGroup>
      <p className={css.note}>
        {index
          ? '保存后按新点位条件检查，原来的提醒和依据保留在历史记录中。'
          : '保存后取消旧约定下的任务，按新约定研究。'}
      </p>
      {!externalActions && (
        <div className={form.actions}>
          <button className={css.button} data-variant="primary" disabled={busy || !model.ruleReady}>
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
