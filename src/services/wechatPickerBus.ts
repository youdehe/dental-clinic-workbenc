/**
 * 全应用只保留一个微信内嵌选择器实例：登录一次后，顶栏“影像对接”、病历“微信选图”、
 * 影像上传里的入口都复用同一个内嵌页面，关闭弹窗也不销毁页面，所以不需要重复扫码登录。
 */
type PickHandler = (files: File[]) => void | Promise<void>;

let handler: PickHandler | null = null;
let open = false;
const listeners = new Set<() => void>();

function notify() {
  listeners.forEach((listener) => listener());
}

/** 打开微信选择器；不传处理器时，选中的照片交给顶栏默认流程（归档到影像管理）。 */
export function openWechatPicker(next?: PickHandler) {
  handler = next ?? null;
  open = true;
  notify();
}

export function closeWechatPicker() {
  if (!open) return;
  handler = null;
  open = false;
  notify();
}

export function isWechatPickerOpen() {
  return open;
}

export function getWechatPickerHandler(): PickHandler | null {
  return handler;
}

export function subscribeWechatPicker(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
