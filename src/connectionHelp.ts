import type { Host, Lang } from './types'

export const authHints: Record<string, [string, string]> = {
  auth: [
    'SSH 认证失败。请核对账号和密钥，确认 Mac 与登录钥匙串已解锁，或检查 SSH Agent。',
    'SSH authentication failed. Check your account and key, unlock the Mac and login keychain, or check your SSH agent.',
  ],
  authKeychain: [
    'SSH 无法使用 macOS 钥匙串。请解锁 Mac 和登录钥匙串后重试。',
    'SSH could not access the macOS keychain. Unlock the Mac and login keychain, then retry.',
  ],
  authAgentEmpty: [
    'SSH Agent 中没有可用身份。请加载该主机所需的密钥，或确认登录钥匙串可用。',
    'The SSH agent has no identities. Load the key for this host or check the login keychain.',
  ],
  authAgent: [
    'SSH Agent 不可用或拒绝签名。请确认代理已运行并允许使用该密钥。',
    'The SSH agent was unavailable or refused to sign. Check the agent and key access.',
  ],
  authLimit: [
    '服务器拒绝了过多的身份尝试。请核对该主机的密钥配置后再试。',
    'Too many authentication attempts. Check which identities are configured for this host before retrying.',
  ],
  authIdentity: [
    'SSH 无法使用已配置的密钥。请在终端检查密钥路径、权限和解锁状态。',
    'SSH could not use the configured key. Check its path, permissions and unlock state in Terminal.',
  ],
}
export function connectionHelp(host: Host | undefined, lang: Lang) {
  if (host?.reason && Object.hasOwn(authHints, host.reason))
    return authHints[host.reason][lang === 'zh' ? 0 : 1]
  return host?.error
}
