import type { Reference } from './references/reference.ts'

import { crystals } from './references/crystals.ts'
import { detectors } from './references/detectors.ts'
import { diffraction } from './references/diffraction.ts'
import { electron } from './references/electron.ts'
import { events } from './references/events.ts'
import { fields } from './references/fields.ts'
import { hdf5 } from './references/hdf5.ts'
import { imaging } from './references/imaging.ts'
import { metrology } from './references/metrology.ts'
import { microscopy } from './references/microscopy.ts'
import { mirax } from './references/mirax.ts'
import { planetary } from './references/planetary.ts'
import { satellite } from './references/satellite.ts'
import { series } from './references/series.ts'
import { signals } from './references/signals.ts'
import { slides } from './references/slides.ts'
import { stores } from './references/stores.ts'
import { surfaces } from './references/surfaces.ts'
import { ventana } from './references/ventana.ts'
import { weather } from './references/weather.ts'
export const references: readonly Reference[] = [
  ...crystals,
  ...detectors,
  ...diffraction,
  ...electron,
  ...events,
  ...fields,
  ...hdf5,
  ...imaging,
  ...metrology,
  ...microscopy,
  ...mirax,
  ...planetary,
  ...satellite,
  ...series,
  ...signals,
  ...slides,
  ...stores,
  ...surfaces,
  ...ventana,
  ...weather,
]
