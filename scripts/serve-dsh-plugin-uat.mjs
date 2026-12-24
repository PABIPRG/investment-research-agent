// 旧“独立产品 + 连接插件”验收入口已退役；不得启动旁路侧车冒充当前消费者。
console.error('此连接式验收入口已停用。当前单插件由 DSH Profile 自行管理 huohuo-data。请按 docs/单插件本地组合验证.md 使用 plugin-consumer-control.mjs、single-plugin-spike.mjs 和 npm run smoke；亲自安装见 docs/单插件双入口亲自验收.md。')
process.exitCode = process.argv.includes('--help') ? 0 : 1
