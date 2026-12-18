import { bagReader } from './bag.ts'
import { bsbReader } from './bsb.ts'
import { bynReader } from './byn.ts'
import { dtedReader } from './dted.ts'
import { landsatReader } from './landsat.ts'
import { sentinel2Reader } from './sentinel2.ts'
import { ehdrReader } from './ehdr.ts'
import { geoEnviReader } from './envi.ts'
import { ersReader } from './ers.ts'
import { esriAsciiGridReader } from './esri-ascii-grid.ts'
import { geoTiffReader } from './geotiff.ts'
import { geoZarrReader } from './geozarr/index.ts'
import { grassAsciiReader } from './grass-ascii.ts'
import { gtxReader } from './gtx.ts'
import { gxfReader } from './gxf.ts'
import { hfaReader } from './hfa.ts'
import type { GeoRasterReader } from './index.ts'
import { irisReader } from './iris.ts'
import { isgReader } from './isg.ts'
import { jdemReader } from './jdem.ts'
import { lanReader } from './lan.ts'
import { lcpReader } from './lcp.ts'
import { levellerReader } from './leveller.ts'
import { geoNetCdfReader } from './netcdf.ts'
import { geoNetCdf4Reader } from './netcdf4.ts'
import { nitfReader } from './nitf.ts'
import { ntv2Reader } from './ntv2.ts'
import { nwtGrcReader } from './nwt-grc.ts'
import { nwtGrdReader } from './nwt-grd.ts'
import { pcidskReader } from './pcidsk.ts'
import { pcrasterReader } from './pcraster.ts'
import { rmfReader } from './rmf.ts'
import { srtmHgtReader } from './srtm-hgt.ts'
import { surferReader } from './surfer.ts'
import { terragenReader } from './terragen.ts'
import { usgsDemReader } from './usgsdem.ts'
import { worldFileReader } from './world-file.ts'

/** Explicit geo reader set. Importing the base geo namespace does not register readers. */
export const geoReaders: readonly GeoRasterReader[] = Object.freeze([
  geoTiffReader,
  geoZarrReader,
  worldFileReader,
  geoEnviReader,
  esriAsciiGridReader,
  srtmHgtReader,
  geoNetCdfReader,
  geoNetCdf4Reader,
  surferReader,
  grassAsciiReader,
  gxfReader,
  isgReader,
  levellerReader,
  terragenReader,
  jdemReader,
  bynReader,
  gtxReader,
  ntv2Reader,
  rmfReader,
  hfaReader,
  bagReader,
  nitfReader,
  pcidskReader,
  bsbReader,
  ehdrReader,
  ersReader,
  lanReader,
  pcrasterReader,
  lcpReader,
  nwtGrcReader,
  nwtGrdReader,
  irisReader,
  usgsDemReader,
  dtedReader,
  sentinel2Reader,
  landsatReader,
])
