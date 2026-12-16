function ease(t: number) {
  const x = Math.min(1, Math.max(0, t))
  return x * x * (3 - 2 * x)
}

function heightAt(index: number, height: number, ms: number) {
  const row = Math.floor(index / 4)
  const col = index % 4
  // A crest crosses the field from left to right, leaving a plane of pixels.
  const fall = ms - (3 - row + col) * 90
  const lift = 5 * ease(fall / 180)
  const plane = 10
  const down = (plane - height - 5) * ease((fall - 180) / 400)

  // The corners spring back first, then the edges and finally the warm peaks.
  const ring = Math.min(row, 3 - row) + Math.min(col, 3 - col)
  const rise = ms - 1180 - ring * 190 - (3 - row + col) * 40
  const up = (height - plane) * ease(rise / 360)
  const rebound = 8 * (ease((rise - 120) / 240) - ease((rise - 360) / 240))
  const settle = 1.5 * (ease((rise - 440) / 180) - ease((rise - 620) / 180))
  return height + lift + down + up + rebound - settle
}

export function brandFrame(artwork: string, ms: number) {
  // Each column in the SVG has two vertical faces followed by its diamond cap.
  // Move all three upper edges together, keeping the base and the original paints.
  let face = 0
  let delta = 0
  const float = 9 * (ease((ms - 360) / 760) - ease((ms - 1360) / 660))
  const svg = artwork.replace(
    /d="M(\d+) (\d+)(l-?14 8)(?:v(\d+))?/g,
    (_, x: string, y: string, edge: string, side: string | undefined) => {
      if (face % 3 === 0) {
        if (!side) throw new Error('Missing column height')
        delta = Number(side) - heightAt(face / 3, Number(side), ms)
      }
      face++
      const vertical = side ? `v${Number(side) - delta}` : ''
      return `d="M${x} ${Number(y) + delta - float}${edge}${vertical}`
    },
  )
  if (face !== 48) throw new Error('Expected 16 columns in brand-mark.svg')
  return svg
}
