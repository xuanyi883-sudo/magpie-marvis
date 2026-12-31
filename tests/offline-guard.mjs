// 离线测试的原生库硬隔离 —— 在模块加载层拦住 .node 与 process.dlopen。
//
// ⚠ 不能只靠环境变量 MARVIS_NATIVE_FINGERPRINT=0：历史上它只在 loader 一处被检查，
//   fingerprint.mjs 的 tryBeacon() 不看它，测试会悄悄加载真实 Beacon SDK 并联网上报。
//   这里用经过自证的加载拦截封死原生库；每个用例断言「原生加载尝试为 0」。
//
// 必须作为测试文件的第一个 import，保证早于任何 src/ 模块被求值。

import Module from "node:module"

/** 记录所有被拦下的原生库加载尝试；测试断言它不增长，自证用例会临时 +1 再复原 */
export const nativeGuard = { attempts: [] }

if (!globalThis.__MARVIS_OFFLINE_NATIVE_GUARD__) {
  const originalLoad = Module._load
  Module._load = function patchedLoad(request, parent, isMain) {
    if (/\.node$/i.test(String(request))) {
      nativeGuard.attempts.push(String(request))
      throw new Error(`offline guard: blocked native addon load (${request})`)
    }
    return originalLoad.call(this, request, parent, isMain)
  }

  const originalDlopen = process.dlopen
  process.dlopen = function patchedDlopen(module, filename, ...rest) {
    nativeGuard.attempts.push(String(filename))
    throw new Error(`offline guard: blocked process.dlopen (${filename})`)
  }

  globalThis.__MARVIS_OFFLINE_NATIVE_GUARD__ = true
}
