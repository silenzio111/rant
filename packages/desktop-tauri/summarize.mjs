import { readFile } from 'node:fs/promises'

function median(values) {
  const sorted = values.toSorted((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  if (!sorted.length) return null
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

function mib(bytes) {
  return bytes === null ? null : Number((bytes / 1048576).toFixed(1))
}

if (process.argv.length < 3) throw new Error('Usage: node summarize.mjs RUN/memory.json […]')
for (const path of process.argv.slice(2)) {
  const data = JSON.parse(await readFile(path, 'utf8'))
  console.log(path)
  console.table(Object.entries(Object.groupBy(data, (row) => row.phase)).map(([phase, samples]) => {
    const usable = samples.filter((row) => !row.missing?.length && row.full.footprintBytes !== null &&
      (phase !== 'running' || row.processes.some((process) => /(?:^|\/)codex$/.test(process.command))))
    const metric = (group, key) => mib(median(usable.map((row) => row[group][key])))
    return {
      phase, samples: usable.length,
      desktopMiB: metric('desktop', 'footprintBytes'), fullMiB: metric('full', 'footprintBytes'),
      desktopRssMiB: metric('desktop', 'rssBytes'), fullRssMiB: metric('full', 'rssBytes')
    }
  }))
}
