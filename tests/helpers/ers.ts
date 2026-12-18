// Two small, independently readable ERStorage samples. See docs/geo-terrain-grids.md.
export const rgbLabel = `DatasetHeader Begin
 Version = "6.0"
 DataSetType = ERStorage
 DataType = Raster
 ByteOrder = LSBFirst
 CoordinateSpace Begin
  Datum = "NAD27"
  Projection = "NUTM11"
  CoordinateType = EN
  Rotation = 0:0:0
 CoordinateSpace End
 RasterInfo Begin
  CellType = Signed8BitInteger
  NrOfLines = 2
  NrOfCellsPerLine = 3
  NrOfBands = 3
  CellInfo Begin
   Xdimension = 0.5
   Ydimension = 2
  CellInfo End
  RegistrationCoord Begin
   Eastings = 400000
   Northings = 3500000
  RegistrationCoord End
  BandId Begin
   Value = "Red"
  BandId End
  BandId Begin
   Value = "Green"
  BandId End
  BandId Begin
   Value = "Blue"
  BandId End
 RasterInfo End
DatasetHeader End
`
export const rgbRows = [-128, -1, 127, 42, 0, -12, -25, 5, 10, 13, -4, 29, -3, 60, 70, 8, 90, -110]

export const demLabel = `DatasetHeader Begin
 Version = "5.0"
 DataSetType = ERStorage
 DataType = Raster
 HeaderOffset = 512
 ByteOrder = MSBFirst
 CoordinateSpace Begin
  Datum = "GDA94"
  Projection = "GEODETIC"
  CoordinateType = LATLONG
  Rotation = 0:0:0.0
 CoordinateSpace End
 RasterInfo Begin
  CellType = IEEE4ByteReal
  NrOfLines = 2
  NrOfCellsPerLine = 3
  NrOfBands = 1
  NullCellValue = -9999.0
  CellInfo Begin
   Xdimension = 0.125
   Ydimension = 0.25
  CellInfo End
  RegistrationCellX = 0
  RegistrationCellY = 0
  RegistrationCoord Begin
   Longitude = 141:30:0.0
   Latitude = -38:15:30.0
  RegistrationCoord End
  BandId Begin
   Value = "Surface"
  BandId End
 RasterInfo End
DatasetHeader End
`

export function demBytes() {
  const data = new Uint8Array(512 + 24).fill(0x5a)
  const view = new DataView(data.buffer)
  for (const [i, value] of [-9999, -1.25, 0, 8.375, -9999, 2048.5].entries())
    view.setFloat32(512 + i * 4, value, false)
  return data
}
