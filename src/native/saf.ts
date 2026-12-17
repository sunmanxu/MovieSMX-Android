import { Capacitor, registerPlugin } from '@capacitor/core'

/** 原生 SAF（系统文件选择器）桥，StoragePlugin.java */
interface StoragePluginApi {
  pickFolder(): Promise<{ ok: boolean; uri?: string; name?: string; error?: string }>
  folderStatus(o: { uri: string }): Promise<{ ok: boolean; name?: string; error?: string }>
  readTreeText(o: { uri: string; name: string }): Promise<{ ok: boolean; content?: string; missing?: boolean; error?: string }>
  writeTreeText(o: { uri: string; name: string; content: string }): Promise<{ ok: boolean; error?: string }>
  saveText(o: { name: string; mime: string; content: string }): Promise<{ ok: boolean; uri?: string; name?: string; error?: string }>
  pickFile(o: { mime?: string }): Promise<{ ok: boolean; uri?: string; name?: string; size?: number; mime?: string; error?: string }>
  readUriText(o: { uri: string }): Promise<{ ok: boolean; content?: string; error?: string }>
  pickVideo(): Promise<{
    ok: boolean
    items?: { uri: string; name: string; size: number; mime: string }[]
    error?: string
  }>
}

const Storage = registerPlugin<StoragePluginApi>('Storage')

export const saf = Storage

export async function isNative(): Promise<boolean> {
  return Capacitor.isNativePlatform()
}

export const safAvailable = (): boolean => Capacitor.isNativePlatform()