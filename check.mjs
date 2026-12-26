// 用已有的 TypeScript 语法树检查约定，避免再引入一套 lint 依赖。
import ts from 'typescript'
import { globSync, readFileSync } from 'node:fs'

for (const path of globSync(['apps/*/src/**/*.{ts,vue}', 'packages/*/src/**/*.ts', 'apps/*/*.config.ts'])) {
  const source = readFileSync(path, 'utf8')
  const text = path.endsWith('.vue') ? source.match(/<script[^>]*>([\s\S]*?)<\/script>/)?.[1] ?? '' : source
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  function visit(node) {
    if (node.kind === ts.SyntaxKind.AnyKeyword || ts.isNonNullExpression(node) ||
      (ts.isPropertyDeclaration(node) && node.exclamationToken)) {
      const { line } = file.getLineAndCharacterOfPosition(node.getStart())
      console.error(path + ':' + (line + 1) + ' 禁用 any 和非空断言')
      process.exitCode = 1
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
}
