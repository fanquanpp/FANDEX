import { readFileSync, readdirSync, existsSync, rmSync, rmdirSync } from 'node:fs';
import { parseFrontmatter } from '../../app-web/scripts/lib/frontmatter.mjs';
import { writeIfChanged } from '../../app-web/scripts/lib/data-cache.mjs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));

const ROOT = join(__dirname, '..', '..');
const ASSETS = join(__dirname, '..', 'assets');

const CONTENT_DIR = join(ROOT, 'cnt-content', 'full');
const METADATA_DIR = join(ROOT, 'shd-shared', 'metadata');
const SYNTAX_DIR = join(ROOT, 'app-web', 'public', 'syntax-data');
const SYNTAX_INDEX_SRC = join(ROOT, 'app-web', 'src', 'data', 'syntax-index.json');
const MERMAID_RUNTIME = join(ASSETS, 'mermaid', 'mermaid.min.js');
const ROOT_PKG = join(ROOT, 'package.json');

function copyFile(src, dest) {
    writeIfChanged(dest, readFileSync(src));
}

// 索引和离线正文共用同一份清单，先校验再写入。
function collectDocs() {
    const docs = [];
    for (const folder of readdirSync(CONTENT_DIR, { withFileTypes: true })) {
        if (!folder.isDirectory() || !/^\d+-[a-z][a-z0-9-]*$/.test(folder.name)) continue;
        const module = folder.name.replace(/^\d+-/, '');
        const dir = join(CONTENT_DIR, folder.name);
        for (const file of readdirSync(dir)) {
            if (!file.endsWith('.md') || file.startsWith('_') || file.includes('MERGED')) continue;
            const path = join(dir, file);
            const text = readFileSync(path, 'utf8').replace(/\r\n?/g, '\n');
            const { data: fm } = parseFrontmatter(text);
            if (fm.module !== module || !fm.title) throw new Error('无效的文档元数据 ' + path);
            const slug = file.slice(0, -3);
            const entry = {
                slug, title: fm.title, module, category: fm.category ?? '',
                difficulty: fm.difficulty ?? 'beginner', description: fm.description ?? '',
                order: Number(fm.order) || 0,
                updated: fm.updated instanceof Date ? fm.updated.toISOString().slice(0, 10) : fm.updated ?? '',
            };
            docs.push({ entry, text, file });
        }
    }
    if (!docs.length) throw new Error('未找到文档，停止生成');
    return docs.sort(({ entry: a }, { entry: b }) => a.module.localeCompare(b.module) || a.order - b.order);
}

function generateVersionJson() {
    const { version } = JSON.parse(readFileSync(ROOT_PKG, 'utf8'));
    const dest = join(ASSETS, 'version.json');
    if (existsSync(dest) && JSON.parse(readFileSync(dest, 'utf8')).version === version) return;
    writeIfChanged(dest, JSON.stringify({ version, generatedAt: new Date().toISOString() }));
}

function verifyMermaidRuntime() {
    if (!existsSync(MERMAID_RUNTIME)) {
        console.error('  [error] assets/mermaid/mermaid.min.js 缺失（随仓库提交的 vendored 文件），mermaid 图将无法渲染');
        process.exit(1);
    }
    console.log('  [ok] assets/mermaid/mermaid.min.js 存在');
}

function copyDocs(docs) {
    const root = join(ASSETS, 'docs');
    const expected = new Set();
    for (const { entry, file, text } of docs) {
        const dest = join(root, entry.module, file);
        expected.add(dest);
        writeIfChanged(dest, text);
    }
    // 只清理生成的 Markdown，保留模块目录中的其他文件。
    for (const folder of readdirSync(root, { withFileTypes: true })) {
        if (!folder.isDirectory()) continue;
        const dir = join(root, folder.name);
        for (const file of readdirSync(dir, { withFileTypes: true })) {
            const path = join(dir, file.name);
            if (file.isFile() && file.name.endsWith('.md') && !expected.has(path)) rmSync(path);
        }
        if (!readdirSync(dir).length) rmdirSync(dir);
    }
    rewritePubspecAssetBlock([...new Set(docs.map(d => d.entry.module))].sort());
}

// Flutter 目录资产只展开一层：docs 顶层全是模块子目录，必须逐目录显式登记。
// pubspec 中以 BEGIN/END content-assets 标记块维护，由本脚本自动重写。
function rewritePubspecAssetBlock(moduleIds) {
    const pubspecPath = join(__dirname, '..', 'pubspec.yaml');
    const raw = readFileSync(pubspecPath, 'utf-8');
    const begin = raw.indexOf('    # BEGIN content-assets');
    const end = raw.indexOf('    # END content-assets');
    if (begin < 0 || end <= begin) {
        throw new Error('pubspec.yaml 缺少 content-assets 标记块');
    }
    const lines = moduleIds.map(id => `    - assets/docs/${id}/`);
    const next = raw.slice(0, begin) + '    # BEGIN content-assets (generate-content.mjs 维护，勿手改)\n' +
        (lines.length ? lines.join('\n') + '\n' : '') +
        raw.slice(end);
    writeIfChanged(pubspecPath, next);
    console.log(`  [gen] pubspec content-assets 登记 ${moduleIds.length} 个模块目录`);
}

function main() {
    if (!existsSync(SYNTAX_INDEX_SRC) || !existsSync(SYNTAX_DIR)) {
        throw new Error('缺少语法速查产物，请在仓库根目录运行 pnpm sync:mobile');
    }
    verifyMermaidRuntime();
    const docs = collectDocs();
    const metadata = join(ASSETS, 'metadata');
    generateVersionJson();
    copyFile(join(METADATA_DIR, 'modules.json'), join(metadata, 'modules.json'));
    writeIfChanged(join(metadata, 'doc-index.json'), JSON.stringify(docs.map(d => d.entry)));
    const lpDir = join(METADATA_DIR, 'learning-path');
    for (const file of readdirSync(lpDir).filter(f => f.endsWith('.json'))) {
        copyFile(join(lpDir, file), join(metadata, 'learning-path', file));
    }
    copyFile(SYNTAX_INDEX_SRC, join(metadata, 'syntax-index.json'));
    const { languages } = JSON.parse(readFileSync(SYNTAX_INDEX_SRC, 'utf8'));
    for (const { id } of languages) {
        copyFile(join(SYNTAX_DIR, id + '.json'), join(ASSETS, 'syntax-data', id + '.json'));
    }
    copyDocs(docs);
    console.log('移动端内容同步完成，共 ' + docs.length + ' 篇文档');
}

main();
