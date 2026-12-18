# Synthetic Earth observation controls

These small test arrays contain invented values to check fill codes,
validity limits and axis order across tile and chunk boundaries. The test
scale of 0.125 makes the expected temperatures exact in binary. They are
not measurements. The GeoTIFF uses an arbitrary UTM grid.

The file names and attributes select the profiles. These are the full
generation instructions using netCDF4 1.7.5.1.post1, Rasterio 1.5.2 and
NumPy 2.5.5 from the corpus environment. Run in the repository root.

```python
from pathlib import Path
import netCDF4 as nc, rasterio as rio, numpy as np
root=Path('tests/fixtures/earth-observation')
for name,axes,product,dn,fill in [
 ('viirs',('Rows','Columns'),dict(platform='NOAA-20',instrument='VIIRS',title='LST'),[2599,2600,2700,28600,28601],-32768),
 ('slstr',('rows','columns'),dict(product_name='S3B_SL_2_LST____CONTROL'),[-32767,-1,0,1,32767],-32768),
 ('abi',('y','x'),dict(platform_ID='G16',dataset_name='OR_ABI-L2-CMIPC-M6C13_G16_CONTROL'),[-2,0,1,4095,4096],-1)]:
 with nc.Dataset(root/(name+'.nc'),'w',format='NETCDF4') as d:
  d.setncatts(product)
  for axis,length in zip(axes,[3,6]):d.createDimension(axis,length)
  var=d.createVariable('CMI' if name=='abi' else 'LST','i2',axes,zlib=True,fill_value=fill,chunksizes=(2,3))
  var[:]=np.array([[fill]*6,dn+[fill],[fill]+dn],dtype='i2')
  var.units='Kelvin' if name=='viirs' else 'K'
  var.scale_factor=np.float32(.125)
  var.add_offset=np.float32(200)
  if name=='slstr':
   var.valid_min=np.int16(-32767);var.valid_max=np.int16(32767)
   var.standard_name='surface_temperature'
  if name=='viirs':var.valid_range=np.array([2600,28600],'i2')
  if name=='abi':
   var._Unsigned='true';var.standard_name='toa_brightness_temperature'
   var.valid_range=np.array([0,4095],'i2')
with rio.open(root/'control.tif','w',driver='GTiff',height=4800,width=4800,count=1,dtype='int16',tiled=True,blockxsize=512,blockysize=512,sparse_ok=True,nodata=-3000,compress='deflate',crs='EPSG:32610',transform=rio.transform.from_origin(1,1,250,250)) as ds:
 ds.set_band_description(1,'250m 16 days NDVI')
 ds.set_band_unit(1,'NDVI')
 ds.scales=(10000.,)
 ds.update_tags(identifier_product_doi='10.5067/MODIS/MOD13Q1.061')
 ds.write(np.array([[-3000,-2001,-2000,0,1279,10000,10001]],dtype='i2'),1,window=((511,512),(509,516)))
```
