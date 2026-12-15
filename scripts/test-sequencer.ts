import { relative, sep } from 'node:path'
import { BaseSequencer, type TestSpecification } from 'vitest/node'
import { balanceFiles, duration, shardWorkers } from './test-schedule.ts'

export class TestSequencer extends BaseSequencer {
  private path(file: TestSpecification) {
    return relative(this.ctx.config.root, file.moduleId).split(sep).join('/')
  }

  override async shard(files: TestSpecification[]) {
    const shard = this.ctx.config.shard
    if (!shard || !files.every((file) => file.project.name === 'slow')) return super.shard(files)
    const paths = files.map((file) => this.path(file))
    const selected = balanceFiles(paths, shard.count, shardWorkers)[shard.index - 1]
    if (!selected) throw new Error(`Invalid slow shard ${shard.index}/${shard.count}`)
    const members = new Set(selected.files)
    return files.filter((file) => members.has(this.path(file)))
  }

  override async sort(files: TestSpecification[]) {
    const sorted = await super.sort(files)
    return sorted.sort((a, b) => duration(this.path(b)) - duration(this.path(a)))
  }
}
