#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  parseArgs,
  repositoryIndex,
  sampleRepositoryFiles,
  readTextLimited,
  asInt,
} from './lib/common.mjs';
import { githubMetadata } from './lib/github-metadata.mjs';

const MODES = {
  quick: { files: 100, depth: 8, readme: 3500, manifests: 12 },
  standard: { files: 350, depth: 14, readme: 6500, manifests: 30 },
  deep: { files: 1500, depth: 20, readme: 10000, manifests: 60 },
};
const manifestNames = new Set([
  'package.json',
  'pyproject.toml',
  'requirements.txt',
  'go.mod',
  'Cargo.toml',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'Gemfile',
  'composer.json',
  'Pipfile',
  'mix.exs',
  'Dockerfile',
  'docker-compose.yml',
  'compose.yaml',
  'tsconfig.json',
]);
const githubUrl = (value) => {
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (
    url.protocol !== 'https:' ||
    url.hostname !== 'github.com' ||
    url.username ||
    url.password ||
    url.port ||
    url.search ||
    url.hash
  )
    throw new Error('Only clean HTTPS github.com repository URLs are supported');
  const match = url.pathname.match(/^\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/);
  if (!match || match[1].startsWith('.') || match[2].startsWith('.'))
    throw new Error('Expected https://github.com/OWNER/REPO');
  return {
    normalized: `https://github.com/${match[1]}/${match[2]}`,
    name: `${match[1]}/${match[2]}`,
  };
};
function getCommit(root) {
  try {
    const c = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return /^[a-f0-9]{40,64}$/.test(c) ? c : null;
  } catch {
    return null;
  }
}
function describeManifest(file, relative) {
  let body;
  try {
    body = readTextLimited(file, 256 * 1024);
  } catch {
    return { path: relative, kind: 'manifest', note: 'file skipped (too large/binary)' };
  }
  const name = path.basename(file);
  if (name === 'package.json') {
    try {
      const j = JSON.parse(body);
      return {
        path: relative,
        kind: 'node',
        package_name: typeof j.name === 'string' ? j.name : null,
        package_type: j.type || null,
        dependencies: Object.keys(j.dependencies || {}).slice(0, 65),
        dev_dependencies: Object.keys(j.devDependencies || {}).slice(0, 40),
        scripts: Object.keys(j.scripts || {}).slice(0, 24),
        workspaces: Array.isArray(j.workspaces) ? j.workspaces.slice(0, 20) : [],
      };
    } catch {
      return { path: relative, kind: 'node', note: 'invalid JSON' };
    }
  }
  if (name === 'go.mod')
    return {
      path: relative,
      kind: 'go',
      module: body.match(/^module\s+(\S+)/m)?.[1] || null,
      declared_requires: (body.match(/^\s*([\w./-]+)\s+v\d[^\r\n]*/gm) || []).slice(0, 30),
    };
  if (name === 'requirements.txt')
    return {
      path: relative,
      kind: 'python',
      declared_dependencies: body
        .split(/\r?\n/)
        .filter((x) => x.trim() && !/^\s*#/.test(x))
        .slice(0, 45),
    };
  if (name === 'pyproject.toml')
    return {
      path: relative,
      kind: 'python',
      project_name: body.match(/^name\s*=\s*["']([^"']+)/m)?.[1] || null,
      build_backend: body.match(/^build-backend\s*=\s*["']([^"']+)/m)?.[1] || null,
      note: 'inspect actual TOML for dependency details',
    };
  return { path: relative, kind: 'manifest', note: 'present; inspect directly for specifics' };
}
async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.repo || !args.out)
    throw new Error(
      'Usage: node scripts/repo-scan.mjs --repo <GitHubURL|localPath> --mode standard --out <dir>',
    );
  const mode = args.mode || 'standard';
  if (!MODES[mode]) throw new Error('mode must be quick, standard or deep');
  const opts = MODES[mode];
  const maxFiles = asInt(args['max-files'], opts.files, 20, 5000);
  const outputDir = path.resolve(args.out);
  fs.mkdirSync(outputDir, { recursive: true });
  const remote = githubUrl(args.repo);
  let root;
  if (remote) {
    root = path.join(outputDir, 'repo-cache');
    if (!fs.existsSync(root)) {
      execFileSync(
        'git',
        [
          '-c',
          'core.hooksPath=/dev/null',
          'clone',
          '--depth',
          '1',
          '--filter=blob:none',
          '--no-recurse-submodules',
          '--',
          remote.normalized,
          root,
        ],
        {
          encoding: 'utf8',
          timeout: 120000,
          maxBuffer: 1024 * 1024,
          env: {
            ...process.env,
            GIT_TERMINAL_PROMPT: '0',
            GIT_LFS_SKIP_SMUDGE: '1',
            GIT_CONFIG_NOSYSTEM: '1',
            GIT_CONFIG_GLOBAL: '/dev/null',
            GIT_CONFIG_SYSTEM: '/dev/null',
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );
    }
  } else root = path.resolve(args.repo);
  if (!fs.statSync(root).isDirectory()) throw new Error('Repository path must be a directory');
  const omit = new Set();
  if (outputDir !== root && outputDir.startsWith(root + path.sep)) omit.add(outputDir);
  const indexed = repositoryIndex(root, { maxDepth: opts.depth, excludePaths: omit });
  const filenames = sampleRepositoryFiles(indexed.files, maxFiles);
  const truncated = !indexed.coverage.complete || filenames.length < indexed.files.length;
  // Root and workspace manifests are selected independently from the display sample.
  const manifestFiles = sampleRepositoryFiles(
    indexed.files.filter((f) => manifestNames.has(path.basename(f.path))),
    opts.manifests,
  );
  const manifests = manifestFiles.map((f) => describeManifest(path.join(root, f.path), f.path));
  // Inspect root README independently from the bounded file list; a large tree must not hide it.
  const rootReadmePath = ['README.md', 'README.MD', 'README.rst', 'README.txt', 'README'].find(
    (n) => fs.existsSync(path.join(root, n)) && fs.lstatSync(path.join(root, n)).isFile(),
  );
  const readmeFile = rootReadmePath
    ? { path: rootReadmePath }
    : filenames.find((f) => /^readme(?:\.md|\.rst|\.txt)?$/i.test(f.path));
  let readme = null;
  if (readmeFile) {
    try {
      const body = readTextLimited(path.join(root, readmeFile.path), 512 * 1024);
      readme = {
        path: readmeFile.path,
        excerpt: body.slice(0, opts.readme),
        excerpt_truncated: body.length > opts.readme,
      };
    } catch (e) {
      readme = { path: readmeFile.path, error: e.message };
    }
  }
  const warnings = [];
  if (filenames.length < indexed.files.length)
    warnings.push(`File list capped at ${maxFiles} paths; not an exhaustive inventory.`);
  if (!indexed.coverage.complete)
    warnings.push(
      `Metadata index incomplete: ${indexed.coverage.reasons.join(', ')}. Narrow search to a directory; absence from this index does not establish absence from the repository.`,
    );
  if (!readme) warnings.push('No root README found in scanned sample.');
  if (readme?.excerpt_truncated)
    warnings.push('README excerpt truncated; inspect source file for complete text.');
  if (remote && fs.existsSync(path.join(root, '.gitmodules')))
    warnings.push('Submodules were not initialized; implementation may be missing.');
  const language = {};
  const extMap = {
    '.ts': 'TypeScript',
    '.tsx': 'TypeScript',
    '.js': 'JavaScript',
    '.jsx': 'JavaScript',
    '.mjs': 'JavaScript',
    '.py': 'Python',
    '.go': 'Go',
    '.rs': 'Rust',
    '.java': 'Java',
    '.kt': 'Kotlin',
    '.swift': 'Swift',
    '.rb': 'Ruby',
    '.php': 'PHP',
    '.c': 'C',
    '.cpp': 'C++',
    '.cs': 'C#',
  };
  for (const f of filenames) {
    const l = extMap[path.extname(f.path)];
    if (l) language[l] = (language[l] || 0) + 1;
  }
  const snapshot = {
    schema_version: '1.0',
    mode,
    repository: {
      input: args.repo,
      url: remote?.normalized || null,
      name: remote?.name || path.basename(root),
      local_path: root,
      commit: getCommit(root),
    },
    scanned_at: new Date().toISOString(),
    coverage: {
      sampled_files: filenames.length,
      hit_file_cap: truncated,
      max_depth: opts.depth,
      excludes: 'git metadata, symlinks, secrets, generated/vendor/dependency folders',
    },
    project_metadata: await githubMetadata(remote?.name),
    language_file_counts_sample: language,
    readme,
    manifests,
    file_map: filenames,
    file_index: indexed.files,
    index_coverage: indexed.coverage,
    directory_map: [
      ...new Set(indexed.files.map((f) => (f.path.includes('/') ? f.path.split('/')[0] : '.'))),
    ].slice(0, 100),
    scan_warnings: warnings,
  };
  fs.writeFileSync(path.join(outputDir, 'snapshot.json'), JSON.stringify(snapshot, null, 2) + '\n');
  console.log(
    JSON.stringify(
      {
        snapshot: path.join(outputDir, 'snapshot.json'),
        repo_root: root,
        commit: snapshot.repository.commit,
        sampled_files: filenames.length,
        warnings,
      },
      null,
      2,
    ),
  );
}
try {
  await main();
} catch (e) {
  console.error(`[repo-scan] ${e.message}`);
  process.exitCode = 1;
}
