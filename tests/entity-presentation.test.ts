import test from 'node:test'
import assert from 'node:assert/strict'
import { entityTypes, entityGroups } from '../product/entities/presentation.generated.js'
import { entityPresentation, entityQuestionId, parseEntityQuestionId } from '../product/entities/presentation.js'
import { questionEntityTypes } from '../product/ui/dsh/entity-questions.js'

test('20 个二级类型全部有专用图标，一级类别决定色系，未知类型有兜底',()=>{
 assert.equal(Object.keys(entityTypes).length,20)
 assert.equal(Object.keys(entityGroups).length,6)
 for(const [code,fact] of Object.entries(entityTypes)){
  const display=entityPresentation(code)
  assert.equal(display.family,fact.parent)
  assert.notEqual(display.icon,'search')
  assert.ok(display.label)
 }
 assert.equal(entityPresentation('ENTITY_01_01').family,entityPresentation('ENTITY_01_02').family)
 assert.notEqual(entityPresentation('ENTITY_01_01').icon,entityPresentation('ENTITY_01_02').icon)
 assert.equal(entityPresentation('ENTITY_99_99').icon,'search')
})

test('原生问题 ID 携带类型编码，改中文或英文选项不改变图标映射',()=>{
 const codes=['ENTITY_01_01','ENTITY_02_01']
 const id=entityQuestionId('subject:中文',codes)
 assert.deepEqual(parseEntityQuestionId(id),{subject:'subject:中文',types:codes})
 const question={id,options:[{label:'完全不同的股票文字'},{label:'Company · Kstar'},{label:'重新说明对象'}]}
 assert.deepEqual([...questionEntityTypes(question)],[['完全不同的股票文字','ENTITY_01_01'],['Company · Kstar','ENTITY_02_01']])
 assert.equal(parseEntityQuestionId('hh-entity-v1:%broken:ENTITY_01_01'),undefined)
 assert.equal(questionEntityTypes({...question,options:[{label:'缺失选项'}]}).size,0)
})
