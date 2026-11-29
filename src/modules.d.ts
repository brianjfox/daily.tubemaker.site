// Modules without their own type declarations.
declare module "jpeg-js/lib/decoder.js" {
  const decode: (data: Uint8Array, opts?: Record<string, unknown>) => { width: number; height: number; data: Uint8Array };
  export default decode;
}
