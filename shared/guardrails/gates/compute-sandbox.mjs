// Where a business plugin's 業務の関数 file runs on the server: QuickJS in WebAssembly with no host function, under
// time, memory and stack limits (design 「業務のプログラムをサーバーで動かす」 12/21). Loosening it lets a plugin's code
// reach the server's data, keys, files or network.
export default { file: 'server/src/adapters/compute-sandbox.ts', types: [] }
