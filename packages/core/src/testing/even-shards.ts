/** Test-only: parts for `--shard` that take about as long as each other. Vitest itself divides the files at random. */
import { statSync } from "node:fs";

import { BaseSequencer, type TestSpecification } from "vitest/node";

/** What a file is likely to take. Those with a Postgres take nearly all the time, and one that is twice as long not twice as much. */
const weightOf = ({ moduleId }: TestSpecification): number =>
  Math.sqrt(statSync(moduleId).size) * (moduleId.includes(".integration.") ? 1 : 0.1);

export class EvenShards extends BaseSequencer {
  /** The heaviest file first, each to the part that has the least so far. */
  override shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { count, index } = this.ctx.config.shard ?? { count: 1, index: 1 };
    const parts = Array.from({ length: count }, () => ({ files: [] as TestSpecification[], weight: 0 }));

    const weighed = files
      .map((file) => ({ file, weight: weightOf(file) }))
      .toSorted((a, b) => b.weight - a.weight || (a.file.moduleId < b.file.moduleId ? -1 : 1));

    for (const { file, weight } of weighed) {
      const [lightest] = parts.toSorted((a, b) => a.weight - b.weight);

      lightest.files.push(file);
      lightest.weight += weight;
    }

    return Promise.resolve(parts[index - 1].files);
  }
}
