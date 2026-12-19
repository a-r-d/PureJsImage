import {
  checkSmoke,
  corpusCounts,
  corpusUrl,
  libraryUrl,
  measurementCases,
  previousUrl,
  referenceUrl,
  unsupportedUrl,
} from '../../../data/measurement-cases.ts'
import snapshot from '../../../data/measurement-corpus.json' with { type: 'json' }

export const prerender = true

export function GET(): Response {
  const rows = measurementCases.map((row) => {
    const references = row.checks.map((check) => `[${check.file}](${check.url})`).join(', ')
    return `| ${row.familyName} | [${row.title}](${row.url}) | ${row.source}, ${row.change} | ${row.operations.join(', ')} | ${row.verification.join(', ')} | ${references} | [${row.rights}](${row.rightsUrl}) |`
  })
  const markdown = `# Scientific measurement test corpus

## Quick Answer

On ${snapshot.date}, the [unreleased library](${libraryUrl}) passed ${snapshot.catalog.passed} of ${snapshot.catalog.total} cases in the [pinned corpus](${corpusUrl}/generated/coverage.json) on Linux x64 with Node 26.15.0. The [GSC grid](${unsupportedUrl}) had no matching reader. All ${measurementCases.length} cases in the measurement collection passed and replayed with [independent Python recipes](${referenceUrl}).

## Measurement cases

Each case links to its source, pinned hashes, expected numbers and tolerances. A pass applies only to that selection. Keep the ${corpusCounts.unknownRights} acquisitions with unknown redistribution rights external. The EDS partial map exposes a stored spectrum without a complete spatial product. The ENVI controls with missing units reject physical windows and still supply raw indices.

| Family | Case | Input and change | Operation | Verification | Reference | Rights |
| --- | --- | --- | --- | --- | --- | --- |
${rows.join('\n')}

## Count the additions

Relative to the [701-case catalog](${previousUrl}), the measurement collection contains ${corpusCounts.new} new cases, ${corpusCounts.revised} revised cases and ${corpusCounts.controls} unchanged controls. The ${corpusCounts.rawRegions} added region records repeat five ENVI selections and one HSpy selection across layouts. There are ${snapshot.distinctAddedRegions} distinct additional regions and ${corpusCounts.windows} optical windows across ${snapshot.datasets} logical datasets, including ${snapshot.newDatasets} new datasets.

## Repeat eight cases offline

Use separate sibling checkouts of PureJsImage and PureJsImage-corpus at the linked commits. Run npm ci in both and npm run build in the library, then run the following in the corpus directory.

\`\`\`sh
${checkSmoke}
\`\`\`

Expect ${corpusCounts.offline} passes. For external data and Python setup see the [replay guide](${referenceUrl}). [Case data](https://purejsimage.com/scientific/corpus.json) · [Measurement workflows](https://purejsimage.com/scientific/measurements/) · [Benchmarks](https://purejsimage.com/scientific/benchmarks/)
`
  return new Response(markdown, { headers: { 'Content-Type': 'text/markdown; charset=utf-8' } })
}
