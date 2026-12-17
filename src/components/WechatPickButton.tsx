import React from 'react';
import { Images } from 'lucide-react';
import { Button } from '@/components/ui';
import { closeWechatPicker, openWechatPicker } from '@/services/wechatPickerBus';

/**
 * 统一的“微信选图”入口：点击后打开全局唯一的微信文件传输助手内嵌窗口，
 * 选中照片后立即关闭弹窗并交给当前上传流程处理。凡需要上传照片的地方都可直接复用。
 */
export function WechatPickButton({
  onPick, label = '微信选图', size = 'sm', variant = 'secondary', disabled, className, iconSize = 14, title,
}: {
  onPick: (files: File[]) => void | Promise<void>;
  label?: string;
  size?: 'sm' | 'md' | 'lg';
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'link';
  disabled?: boolean;
  className?: string;
  iconSize?: number;
  title?: string;
}) {
  return <Button
    size={size}
    variant={variant}
    className={className}
    disabled={disabled}
    icon={<Images size={iconSize} />}
    title={title ?? '从微信文件传输助手接收照片，勾选后放入当前上传位置'}
    onClick={() => openWechatPicker(async (picked) => {
      closeWechatPicker();
      if (picked.length) await onPick(picked);
    })}
  >{label}</Button>;
}
