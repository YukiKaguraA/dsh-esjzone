// ESJ Zone 设置面板（client 侧）。
// 通过 ctx.connection.rpc.call('/esjzone', ...) 调用 host 侧的 RPC 通道，
// host 侧（index.js）负责跑 Puppeteer 登录并把 Cookie 存进配置。
// 密码只在本机进程内流转，不写入聊天记录。
window.__ModuleLoader__.load({
  id: '@local/dsh-esjzone',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback } = React

    const NS = 'esjzone'
    const dict = {
      zh: {
        title: 'ESJ Zone 账号',
        intro: '输入 ESJ Zone 邮箱和密码，登录成功后自动抓取并保存 Cookie。密码只在本机处理，不会写进聊天记录。',
        email: '邮箱',
        emailPh: 'ESJ 登录邮箱',
        password: '密码',
        passwordPh: 'ESJ 登录密码',
        login: '登录并保存 Cookie',
        loggingIn: '登录中…',
        loggedIn: '已登录',
        notLoggedIn: '未登录',
        success: '登录成功，Cookie 已保存',
        failed: '登录失败：',
      },
      en: {
        title: 'ESJ Zone Account',
        intro: 'Enter your ESJ Zone email and password; cookies are fetched and saved locally. The password never leaves this machine and is never written to chat.',
        email: 'Email',
        emailPh: 'ESJ login email',
        password: 'Password',
        passwordPh: 'ESJ login password',
        login: 'Log in & save cookies',
        loggingIn: 'Logging in…',
        loggedIn: 'Logged in',
        notLoggedIn: 'Not logged in',
        success: 'Logged in, cookies saved',
        failed: 'Login failed: ',
      },
    }

    const inputStyle = {
      boxSizing: 'border-box',
      width: '100%',
      padding: '8px 10px',
      fontSize: 14,
      borderRadius: 6,
      border: '1px solid var(--dsw-alias-border, #3a3a3a)',
      background: 'var(--dsw-alias-surface-2, transparent)',
      color: 'var(--dsw-alias-text-primary, inherit)',
      outline: 'none',
    }

    function EsjSection({ t, login, checkStatus }) {
      const [email, setEmail] = useState('')
      const [password, setPassword] = useState('')
      const [busy, setBusy] = useState(false)
      const [loggedIn, setLoggedIn] = useState(false)
      const [checking, setChecking] = useState(true)
      const [message, setMessage] = useState(null)
      const [failed, setFailed] = useState(false)

      useEffect(() => {
        let mounted = true
        checkStatus()
          .then(res => {
            if (!mounted) return
            if (res && res.ok && res.value) {
              setLoggedIn(res.value.loggedIn === true)
              if (res.value.email) setEmail(res.value.email)
            }
          })
          .catch(() => {})
          .finally(() => { if (mounted) setChecking(false) })
        return () => { mounted = false }
      }, [checkStatus])

      const onSubmit = useCallback((e) => {
        e.preventDefault()
        if (busy) return
        setBusy(true)
        setMessage(null)
        login(email, password)
          .then(res => {
            setBusy(false)
            if (res && res.ok) {
              setLoggedIn(true)
              setFailed(false)
              setMessage(t('success'))
              setPassword('')
            } else {
              setFailed(true)
              const detail = res && res.error ? res.error.message : ''
              setMessage(t('failed') + detail)
            }
          })
          .catch(err => {
            setBusy(false)
            setFailed(true)
            setMessage(t('failed') + String((err && err.message) || err))
          })
      }, [busy, email, password, login, t])

      const statusColor = failed
        ? 'var(--dsw-alias-danger, #c62828)'
        : loggedIn
          ? 'var(--dsw-alias-success, #2e7d32)'
          : 'var(--dsw-alias-text-secondary, #888)'

      return h('div', { style: { maxWidth: 440 } },
        h('h2', { style: { margin: '0 0 8px', fontSize: 18 } }, t('title')),
        h('p', { style: { margin: '0 0 20px', fontSize: 13, color: 'var(--dsw-alias-text-secondary, #888)', lineHeight: 1.5 } }, t('intro')),
        h('div', { style: { marginBottom: 14 } },
          h('div', { style: { marginBottom: 6, fontSize: 13 } }, t('email')),
          h('input', {
            type: 'email', value: email, placeholder: t('emailPh'), style: inputStyle,
            onChange: e => setEmail(e.target.value),
          }),
        ),
        h('div', { style: { marginBottom: 18 } },
          h('div', { style: { marginBottom: 6, fontSize: 13 } }, t('password')),
          h('input', {
            type: 'password', value: password, placeholder: t('passwordPh'), style: inputStyle,
            onChange: e => setPassword(e.target.value),
          }),
        ),
        h('button', {
          type: 'button', onClick: onSubmit, disabled: busy || !email || !password,
          style: {
            padding: '8px 16px', fontSize: 14, borderRadius: 6, cursor: busy ? 'default' : 'pointer',
            border: 'none', color: '#fff',
            background: (busy || !email || !password) ? 'var(--dsw-alias-disabled, #555)' : 'var(--dsw-alias-primary, #247bbf)',
          },
        }, busy ? t('loggingIn') : t('login')),
        (checking || loggedIn || message)
          ? h('div', { style: { marginTop: 14, fontSize: 13, color: message ? statusColor : 'var(--dsw-alias-text-secondary, #888)' } },
              message || (checking ? '' : (loggedIn ? t('loggedIn') : t('notLoggedIn'))))
          : null,
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, dict), 'esjzone: section dictionaries')

        const injected = () => ({
          login: (email, password) => fetch('/esjzone/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email, password }),
          }).then(r => r.json()),
          checkStatus: () => fetch('/esjzone/status').then(r => r.json()),
        })

        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'esjzone',
          order: 30,
          label: () => 'ESJ Zone',
          locale: NS,
          inject: injected,
        }, EsjSection))
      },
    }
  },
})
