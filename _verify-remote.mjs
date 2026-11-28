// 验证 buildRemoteService 能在纯 JS 下创建带 Remote 标记的服务类。
process.env.DSH_INSTALL_DIR = 'F:/AI/npm-cache/_npx/1e7f6d9597241db0/node_modules/@deepseek-ai/dsh'

import { buildRemoteService, REMOTE_METHODS_KEY } from './lib/remote.js'

const Cls = await buildRemoteService({
  list: () => ({ ok: true, libraries: [] }),
  detail: (id) => ({ ok: true, id }),
})

console.log('类名:', Cls.name)
console.log('继承链:', Object.getPrototypeOf(Cls).name)

const mark = Cls.prototype[REMOTE_METHODS_KEY]
console.log('原型标记:', JSON.stringify(mark, null, 2))
console.log('标记的方法数:', mark ? mark.methods.length : 0)
console.log('方法名:', mark ? mark.methods.map((m) => m.method).join(', ') : '(无)')
