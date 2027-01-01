// 离线测试的原生库硬隔离 —— 在模块加载层拦住 .node 与 process.dlopen。
//
// ⚠ 不能只靠环境变量 MARVIS_NATIVE_FINGERPRINT=0：历史上它只在 loader 一处被检查，
//   fingerprint.mjs 的 tryBeacon() 不看它，测试会悄悄加载真实 Beacon SDK 并联网上报。
//   这里用经过自证的加载拦截封死原生库；每个用例断言「原生加载尝试为 0」。
//
// 当 MARVIS_OFFLINE_NATIVE_MOCK=1 时，拦截层返回一个假 beacon_napi 模块，
// 让测试走**真实** fingerprint.mjs / protocol.mjs 的签名链路，但绝不加载真实 .node。
//
// 必须作为测试文件的第一个 import，保证早于任何 src/ 模块被求值。

import Module from "node:module"

/** 记录所有非预期的原生库加载尝试；假 SDK 的正常加载不计入（naviteMockCalls 另行记录） */
export const nativeGuard = { attempts: [] }
/** 假 SDK 收到的调用，用于断言 busId / busInfo / init 参数 */
export const nativeMockCalls = { init: [], getUskey: [], getQimei: 0, setCommonParams: null }

const FAKE_QIMEI = "0123456789abcdef012345673000deadbeef"

function fakeBeacon(path) {
  return {
    init(opts) {
      nativeMockCalls.init.push({ path, ...opts })
      return 0
    },
    async setCommonParams(params) {
      nativeMockCalls.setCommonParams = { path, ...params }
    },
    getUskey(busId, busInfo) {
      if (typeof busId !== "string" || !busId) throw new TypeError("busId must be a string")
      if (typeof busInfo !== "string" || !busInfo) throw new TypeError("busInfo must be a string")
      nativeMockCalls.getUskey.push({ path, busId, busInfo })
      return "MOCK_NATIVE_USKEY:" + nativeMockCalls.getUskey.length + ":" + busInfo
    },
    getQimei() {
      nativeMockCalls.getQimei++
      // 配置分支的用例让假 SDK 不出指纹，专门验证 ~/.config/magpie-trae/marvis-qimei.json
      if (process.env.MARVIS_OFFLINE_CONFIG_ONLY === "1") return null
      return FAKE_QIMEI
    },
    getCommonParams() {
      return { guid: FAKE_QIMEI }
    },
  }
}

if (!globalThis.__MARVIS_OFFLINE_NATIVE_GUARD__) {
  const originalLoad = Module._load
  Module._load = function patchedLoad(request, parent, isMain) {
    if (/\.node$/i.test(String(request))) {
      if (process.env.MARVIS_OFFLINE_NATIVE_MOCK === "1" && !globalThis.__MARVIS_OFFLINE_SELFTEST__) {
        return fakeBeacon(String(request))
      }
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
