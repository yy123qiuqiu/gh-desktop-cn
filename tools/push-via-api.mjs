#!/usr/bin/env node
/**
 * 通过 api.github.com 的 Git Data API 推送整个本地 Git 仓库（一次 commit）。
 * 不依赖 github.com 网页或 git push，适用于主站 TLS 被干扰的网络。
 *
 * 用法：
 *   node tools/push-via-api.mjs --token <PAT> [--owner yy123qiuqiu]
 *        [--repo gh-desktop-cn] [--dir .] [--create-repo] [--private]
 *
 * 说明：
 *   - token 只从命令行参数读取，不写入任何配置文件、日志或 .git/config。
 *   - 需要 classic PAT 的 repo 权限（或细粒度 token 的 Contents: read/write）。
 *   - 文件清单取自 git ls-files，内容为工作区实际文件。
 */
import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import { execFileSync } from 'node:child_process';

function parseArgs(argv) {
  const out = { owner: 'yy123qiuqiu', repo: 'gh-desktop-cn', dir: process.cwd(), createRepo: false, private: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--token') out.token = argv[++i];
    else if (a === '--owner') out.owner = argv[++i];
    else if (a === '--repo') out.repo = argv[++i];
    else if (a === '--dir') out.dir = path.resolve(argv[++i]);
    else if (a === '--create-repo') out.createRepo = true;
    else if (a === '--skip-workflows') out.skipWorkflows = true;
    else if (a === '--private') out.private = true;
    else if (a === '--help') { console.log('node tools/push-via-api.mjs --token <PAT> [--owner] [--repo] [--dir] [--create-repo] [--private]'); process.exit(0); }
    else throw new Error('unknown argument: ' + a);
  }
  if (!out.token) throw new Error('缺少 --token；请提供带 repo 权限的 Personal Access Token');
  return out;
}

function api(method, urlPath, token, body) {
  const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
  const headers = {
    'User-Agent': 'gh-desktop-cn-publisher',
    'Accept': 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'Authorization': 'Bearer ' + token
  };
  if (payload) {
    headers['Content-Type'] = 'application/json';
    headers['Content-Length'] = payload.length;
  }
  return new Promise((resolve, reject) => {
    const req = https.request({
      host: 'api.github.com', port: 443, path: urlPath, method,
      headers, timeout: 25000
    }, (res) => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (c) => raw += c);
      res.on('end', () => {
        let json = null;
        try { json = raw ? JSON.parse(raw) : null; } catch (e) { /* 非 JSON 响应 */ }
        if (res.statusCode >= 200 && res.statusCode < 300) resolve({ status: res.statusCode, data: json, headers: res.headers });
        else reject(new Error(method + ' ' + urlPath + ' -> HTTP ' + res.statusCode + ': ' + (json && json.message ? json.message : raw.slice(0, 200))));
      });
    });
    req.on('timeout', () => req.destroy(new Error('request timeout: ' + urlPath)));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function main() {
  const cfg = parseArgs(process.argv.slice(2));
  const base = '/repos/' + cfg.owner + '/' + cfg.repo;

  // 可选：创建远程仓库（当前连接器的 GitHub App 无此权限，用 PAT 可以）
  if (cfg.createRepo) {
    try {
      await api('POST', '/user/repos', cfg.token, {
        name: cfg.repo, private: cfg.private, auto_init: false,
        description: 'GitHub Desktop 中文补丁：CDP 注入 + 远程词典热更新，客户端升级不失效'
      });
      console.log('已创建仓库 ' + cfg.owner + '/' + cfg.repo);
    } catch (e) {
      // 422 表示已存在，继续推送即可
      if (!/HTTP 422/.test(e.message)) throw e;
      console.log('仓库已存在，直接推送');
    }
  }

  // 空仓库无法使用 Git Data API（POST /git/blobs 会返回 409 Git Repository is empty），
  // 先用 Contents API 创建一个种子文件生成首个 commit，让分支存在。
  let headSha = null;
  try {
    const r = await api('GET', base + '/git/ref/heads/main', cfg.token);
    headSha = r.data.object.sha;
  } catch (e) { /* 404 = 空仓库 */ }
  if (!headSha) {
    const seed = 'node_modules/\ndict-cache.json\ndict-meta.json\nconfig.json\n*.log\n.DS_Store\n';
    await api('PUT', base + '/contents/.gitignore', cfg.token, {
      message: 'chore: 初始化空仓库',
      content: Buffer.from(seed).toString('base64'),
      branch: 'main'
    });
    const r = await api('GET', base + '/git/ref/heads/main', cfg.token);
    headSha = r.data.object.sha;
    console.log('空仓库已初始化');
  }

  let files = execFileSync('git', ['ls-files', '-z'], { cwd: cfg.dir, encoding: 'buffer' })
    .toString('utf8').split('\0').filter(Boolean);
  // 缺少 workflow scope 时，GitHub 会隐藏/拒绝 .github/workflows 下的文件，可选跳过
  if (cfg.skipWorkflows) files = files.filter((f) => !f.startsWith('.github/workflows/'));
  if (!files.length) throw new Error('没有找到受 Git 管理的文件');
  console.log('待推送文件 ' + files.length + ' 个');

  const tree = [];
  for (const rel of files) {
    const abs = path.join(cfg.dir, rel);
    if (!fs.statSync(abs).isFile()) continue;
    const content = fs.readFileSync(abs);
    const blob = await api('POST', base + '/git/blobs', cfg.token, {
      content: content.toString('base64'), encoding: 'base64'
    });
    tree.push({ path: rel.split(path.sep).join('/'), mode: '100644', type: 'blob', sha: blob.data.sha });
    process.stdout.write('.');
  }
  console.log('\nblob 上传完成');

  let treeRes;
  try {
    treeRes = await api('POST', base + '/git/trees', cfg.token, { tree });
  } catch (e) {
    // 某些仓库状态下 Git Data API 不可用，改用 Contents API 逐文件写入（每个文件一个 commit）
    console.log('Git Data API 不可用（' + e.message + '），改用 Contents API 逐文件推送');
    for (const f of tree) {
      const abs = path.join(cfg.dir, f.path.split('/').join(path.sep));
      const body = {
        message: 'feat: 同步 ' + f.path,
        content: fs.readFileSync(abs).toString('base64'),
        branch: 'main'
      };
      try {
        const cur = await api('GET', base + '/contents/' + encodeURI(f.path), cfg.token);
        if (cur.data && cur.data.sha) body.sha = cur.data.sha;
      } catch (ignored) { /* 文件不存在，直接创建 */ }
      await api('PUT', base + '/contents/' + encodeURI(f.path), cfg.token, body);
      process.stdout.write('.');
    }
    console.log('\n完成（Contents API）：' + cfg.owner + '/' + cfg.repo + ' @ main, ' + tree.length + ' 个文件');
    return;
  }
  const parentSha = await (async () => {
    try {
      const r = await api('GET', base + '/git/ref/heads/main', cfg.token);
      return r.data.object.sha;
    } catch (e) { return null; }
  })();

  const commitBody = {
    message: parentSha ? 'chore: 同步本地中文补丁仓库' : 'feat: GitHub Desktop 中文补丁（CDP 注入 + 远程词典热更新）',
    tree: treeRes.data.sha
  };
  if (parentSha) commitBody.parents = [parentSha];
  const commit = await api('POST', base + '/git/commits', cfg.token, commitBody);

  if (parentSha) await api('PATCH', base + '/git/refs/heads/main', cfg.token, { sha: commit.data.sha, force: false });
  else await api('POST', base + '/git/refs', cfg.token, { ref: 'refs/heads/main', sha: commit.data.sha });

  console.log('完成：' + cfg.owner + '/' + cfg.repo + ' @ main, commit ' + commit.data.sha.slice(0, 7) + ', ' + tree.length + ' 个文件');
  console.log('词典地址：https://api.github.com/repos/' + cfg.owner + '/' + cfg.repo + '/contents/dict/zh-CN.json');
}

main().catch((e) => { console.error('失败：' + e.message); process.exit(1); });
