// Navigation, sidebar and locale description for the NENE2 docs.
// The ayane.co.jp docs build reads this file; VitePress itself is no longer used.
const defineConfig = <T>(config: T): T => config

import { readdirSync, readFileSync, existsSync } from 'fs'
import { resolve, join, dirname } from 'path'
import { fileURLToPath } from 'url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const DOCS_ROOT = resolve(__dirname, '../docs')

/** howto ディレクトリ内の全 .md ファイルから sidebar items を動的生成 */
function howtoItems(langDir: string, urlPrefix: string) {
  const howtoDir = join(langDir, 'howto')
  if (!existsSync(howtoDir)) return []
  return readdirSync(howtoDir)
    .filter(f => f.endsWith('.md') && f !== 'README.md' && f !== 'by-tag.md')
    .sort()
    .map(file => {
      const slug = file.replace('.md', '')
      const raw = readFileSync(join(howtoDir, file), 'utf-8')
      const title = raw.match(/^# (.+)$/m)?.[1]?.trim() ?? slug
      return { text: title, link: `${urlPrefix}/howto/${slug}` }
    })
}

function nav(t: {
  tutorial: string; howto: string; explanation: string; reference: string
}, p = '') {
  return [
    { text: t.tutorial,    link: `${p}/tutorial/first-api`,     activeMatch: 'tutorial/' },
    { text: t.howto,       link: `${p}/howto/add-custom-route`, activeMatch: 'howto/' },
    { text: t.explanation, link: `${p}/explanation/why-psr`,    activeMatch: 'explanation/' },
    { text: t.reference,   link: `${p}/reference/index`,        activeMatch: 'reference/' },
    {
      text: 'v1.5.104',
      items: [
        { text: 'Changelog',  link: 'https://github.com/hideyukiMORI/NENE2/blob/main/CHANGELOG.md' },
        { text: 'Releases',   link: 'https://github.com/hideyukiMORI/NENE2/releases' },
        { text: 'Packagist',  link: 'https://packagist.org/packages/hideyukimori/nene2' },
      ],
    },
  ]
}

function sidebar(t: {
  tutorialGroup: string; firstApi: string
  howtoGroup: string; howtoIndex: string
  explGroup: string; whyPsr: string; whyDi: string; whyPd: string; whyMcp: string
  devGroup: string; intGroup: string
  refGroup: string; envVars: string; endpoints: string; problemTypes: string
}, p = '', langDir = DOCS_ROOT) {
  // p = '' (en) or '/ja', '/de', ... (other locales)
  // サイドバーキーにロケールプレフィックスを含めることで確実にパスマッチする
  return {
    [`${p}/tutorial/`]: [{
      text: t.tutorialGroup,
      items: [{ text: t.firstApi, link: `${p}/tutorial/first-api` }],
    }],
    [`${p}/howto/`]: [{
      text: t.howtoGroup,
      items: [
        { text: t.howtoIndex, link: `${p}/howto/README` },
        ...howtoItems(langDir, p),
      ],
    }],
    [`${p}/explanation/`]: [{
      text: t.explGroup,
      items: [
        { text: t.whyPsr,  link: `${p}/explanation/why-psr` },
        { text: t.whyDi,   link: `${p}/explanation/why-explicit-wiring` },
        { text: t.whyPd,   link: `${p}/explanation/why-problem-details` },
        { text: t.whyMcp,  link: `${p}/explanation/why-mcp` },
      ],
    }],
    [`${p}/reference/`]: [{
      text: t.refGroup,
      items: [
        { text: t.envVars,      link: `${p}/reference/environment-variables` },
        { text: t.endpoints,    link: `${p}/reference/http-endpoints` },
        { text: t.problemTypes, link: `${p}/reference/problem-details-types` },
      ],
    }],
    [`${p}/development/`]: [
      {
        text: t.devGroup,
        items: [
          { text: 'Setup',                  link: `${p}/development/setup` },
          { text: 'Endpoint scaffold',      link: `${p}/development/endpoint-scaffold` },
          { text: 'Domain layer',           link: `${p}/development/domain-layer` },
          { text: 'Authentication',         link: `${p}/development/authentication-boundary` },
          { text: 'Test database strategy', link: `${p}/development/test-database-strategy` },
          { text: 'Client project start',   link: `${p}/development/client-project-start` },
          { text: 'Howto frontmatter',      link: `${p}/development/howto-frontmatter` },
        ],
      },
      {
        text: t.intGroup,
        items: [
          { text: 'Local MCP server',       link: `${p}/integrations/local-mcp-server` },
          { text: 'MCP client config',      link: `${p}/integrations/local-mcp-client-configuration` },
          { text: 'MCP tools policy',       link: `${p}/integrations/mcp-tools` },
        ],
      },
    ],
  }
}

export default defineConfig({
  title: 'NENE2',
  description: 'Minimal PHP 8.4 JSON API Framework — with MCP and OpenAPI built in.',
  base: process.env.GITHUB_ACTIONS ? '/NENE2/' : '/',
  srcDir: './docs',
  outDir: './.vitepress/dist',
  cleanUrls: true,
  ignoreDeadLinks: true,

  // These directories held internal operational logs (todo/daily/field-trials),
  // now migrated out of this public repo to the private mirror
  // nene-origin/internal-docs/nene2/ (P3, 2026-07-18). The exclude is kept as
  // insurance so that if any same-named directory ever reappears under ./docs it
  // can never be published. Patterns are relative to srcDir (./docs).
  srcExclude: ['todo/**', 'daily/**', 'field-trials/**'],

  head: [['meta', { name: 'theme-color', content: '#3b82f6' }]],

  locales: {
    root: {
      label: 'English',
      lang: 'en',
      themeConfig: {
        nav: nav({ tutorial: 'Tutorial', howto: 'HOWTO', explanation: 'Explanation', reference: 'Reference' }),
        sidebar: sidebar({
          tutorialGroup: 'Tutorial', firstApi: 'Your first API',
          howtoGroup: 'HOWTO', howtoIndex: 'Index',
          explGroup: 'Explanation', whyPsr: 'Why PSR standards?', whyDi: 'Why explicit wiring?', whyPd: 'Why Problem Details?', whyMcp: 'Why MCP?',
          devGroup: 'Development', intGroup: 'Integrations',
          refGroup: 'Reference', envVars: 'Environment variables', endpoints: 'HTTP endpoints', problemTypes: 'Problem Details types',
        }, '', DOCS_ROOT),
        editLink: { pattern: 'https://github.com/hideyukiMORI/NENE2/edit/main/docs/:path', text: 'Edit this page on GitHub' },
        footer: { message: 'Released under the MIT License.', copyright: 'Copyright © 2026 AYANE International Inc.' },
      },
    },

    ja: {
      label: '日本語',
      lang: 'ja',
      themeConfig: {
        nav: nav({ tutorial: 'チュートリアル', howto: 'ハウツー', explanation: '解説', reference: 'リファレンス' }, '/ja'),
        sidebar: sidebar({
          tutorialGroup: 'チュートリアル', firstApi: '最初の API を動かす',
          howtoGroup: 'ハウツー', howtoIndex: 'インデックス',
          explGroup: '解説', whyPsr: 'なぜ PSR 標準？', whyDi: 'なぜ明示的な配線？', whyPd: 'なぜ Problem Details？', whyMcp: 'なぜ MCP？',
          devGroup: '開発ガイド', intGroup: '連携',
          refGroup: 'リファレンス', envVars: '環境変数', endpoints: 'HTTP エンドポイント', problemTypes: 'Problem Details 型',
        }, '/ja', join(DOCS_ROOT, 'ja')),
        editLink: { pattern: 'https://github.com/hideyukiMORI/NENE2/edit/main/docs/:path', text: 'GitHub でこのページを編集' },
        footer: { message: 'MIT ライセンスの下で公開されています。', copyright: 'Copyright © 2026 AYANE International Inc.' },
        docFooter: { prev: '前のページ', next: '次のページ' },
        outlineTitle: 'このページの目次',
        returnToTopLabel: 'トップへ戻る',
        sidebarMenuLabel: 'メニュー',
        darkModeSwitchLabel: 'ダークモード',
      },
    },

    fr: {
      label: 'Français',
      lang: 'fr',
      themeConfig: {
        nav: nav({ tutorial: 'Tutoriel', howto: 'Guides', explanation: 'Explications', reference: 'Référence' }, '/fr'),
        sidebar: sidebar({
          tutorialGroup: 'Tutoriel', firstApi: 'Votre première API',
          howtoGroup: 'Guides pratiques', howtoIndex: 'Index',
          explGroup: 'Explications', whyPsr: 'Pourquoi PSR ?', whyDi: 'Pourquoi le câblage explicite ?', whyPd: 'Pourquoi Problem Details ?', whyMcp: 'Pourquoi MCP ?',
          devGroup: 'Développement', intGroup: 'Intégrations',
          refGroup: 'Référence', envVars: "Variables d'environnement", endpoints: 'Endpoints HTTP', problemTypes: 'Types Problem Details',
        }, '/fr', join(DOCS_ROOT, 'fr')),
        editLink: { pattern: 'https://github.com/hideyukiMORI/NENE2/edit/main/docs/:path', text: 'Modifier cette page sur GitHub' },
        footer: { message: 'Publié sous licence MIT.', copyright: 'Copyright © 2026 AYANE International Inc.' },
        docFooter: { prev: 'Page précédente', next: 'Page suivante' },
        outlineTitle: 'Sur cette page',
        returnToTopLabel: 'Retour en haut',
        sidebarMenuLabel: 'Menu',
        darkModeSwitchLabel: 'Mode sombre',
      },
    },

    zh: {
      label: '简体中文',
      lang: 'zh-Hans',
      themeConfig: {
        nav: nav({ tutorial: '教程', howto: '操作指南', explanation: '原理说明', reference: '参考' }, '/zh'),
        sidebar: sidebar({
          tutorialGroup: '教程', firstApi: '创建你的第一个 API',
          howtoGroup: '操作指南', howtoIndex: '索引',
          explGroup: '原理说明', whyPsr: '为什么选择 PSR？', whyDi: '为什么使用显式装配？', whyPd: '为什么使用 Problem Details？', whyMcp: '为什么选择 MCP？',
          devGroup: '开发指南', intGroup: '集成',
          refGroup: '参考', envVars: '环境变量', endpoints: 'HTTP 端点', problemTypes: 'Problem Details 类型',
        }, '/zh', join(DOCS_ROOT, 'zh')),
        editLink: { pattern: 'https://github.com/hideyukiMORI/NENE2/edit/main/docs/:path', text: '在 GitHub 上编辑此页' },
        footer: { message: '基于 MIT 许可证发布。', copyright: 'Copyright © 2026 AYANE International Inc.' },
        docFooter: { prev: '上一页', next: '下一页' },
        outlineTitle: '本页目录',
        returnToTopLabel: '返回顶部',
        sidebarMenuLabel: '菜单',
        darkModeSwitchLabel: '深色模式',
      },
    },

    'pt-br': {
      label: 'Português (Brasil)',
      lang: 'pt-BR',
      themeConfig: {
        nav: nav({ tutorial: 'Tutorial', howto: 'Guias', explanation: 'Explicação', reference: 'Referência' }, '/pt-br'),
        sidebar: sidebar({
          tutorialGroup: 'Tutorial', firstApi: 'Sua primeira API',
          howtoGroup: 'Guias práticos', howtoIndex: 'Índice',
          explGroup: 'Explicação', whyPsr: 'Por que PSR?', whyDi: 'Por que injeção explícita?', whyPd: 'Por que Problem Details?', whyMcp: 'Por que MCP?',
          devGroup: 'Desenvolvimento', intGroup: 'Integrações',
          refGroup: 'Referência', envVars: 'Variáveis de ambiente', endpoints: 'Endpoints HTTP', problemTypes: 'Tipos Problem Details',
        }, '/pt-br', join(DOCS_ROOT, 'pt-br')),
        editLink: { pattern: 'https://github.com/hideyukiMORI/NENE2/edit/main/docs/:path', text: 'Editar esta página no GitHub' },
        footer: { message: 'Publicado sob a licença MIT.', copyright: 'Copyright © 2026 AYANE International Inc.' },
        docFooter: { prev: 'Página anterior', next: 'Próxima página' },
        outlineTitle: 'Nesta página',
        returnToTopLabel: 'Voltar ao topo',
        sidebarMenuLabel: 'Menu',
        darkModeSwitchLabel: 'Modo escuro',
      },
    },

    de: {
      label: 'Deutsch',
      lang: 'de',
      themeConfig: {
        nav: nav({ tutorial: 'Tutorial', howto: 'Anleitungen', explanation: 'Erläuterungen', reference: 'Referenz' }, '/de'),
        sidebar: sidebar({
          tutorialGroup: 'Tutorial', firstApi: 'Ihre erste API',
          howtoGroup: 'Anleitungen', howtoIndex: 'Index',
          explGroup: 'Erläuterungen', whyPsr: 'Warum PSR?', whyDi: 'Warum explizite Verdrahtung?', whyPd: 'Warum Problem Details?', whyMcp: 'Warum MCP?',
          devGroup: 'Entwicklung', intGroup: 'Integrationen',
          refGroup: 'Referenz', envVars: 'Umgebungsvariablen', endpoints: 'HTTP-Endpunkte', problemTypes: 'Problem-Details-Typen',
        }, '/de', join(DOCS_ROOT, 'de')),
        editLink: { pattern: 'https://github.com/hideyukiMORI/NENE2/edit/main/docs/:path', text: 'Diese Seite auf GitHub bearbeiten' },
        footer: { message: 'Veröffentlicht unter der MIT-Lizenz.', copyright: 'Copyright © 2026 AYANE International Inc.' },
        docFooter: { prev: 'Vorherige Seite', next: 'Nächste Seite' },
        outlineTitle: 'Auf dieser Seite',
        returnToTopLabel: 'Nach oben',
        sidebarMenuLabel: 'Menü',
        darkModeSwitchLabel: 'Dunkelmodus',
      },
    },
  },

  themeConfig: {
    siteTitle: 'NENE2',
    socialLinks: [{ icon: 'github', link: 'https://github.com/hideyukiMORI/NENE2' }],
    search: { provider: 'local' },
    outline: { level: [2, 3] },
  },

  markdown: {
    theme: { light: 'github-light', dark: 'github-dark' },
    lineNumbers: true,
  },
})
