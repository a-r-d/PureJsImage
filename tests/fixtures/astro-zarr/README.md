# Astronomy Zarr test data

Both groups contain synthetic sky brightness values. Python Zarr writes the arrays and reopens
the stored chunks to calculate the expected selections in [oracle.json](oracle.json).
The v2 group uses [XRADIO sky image dimensions](https://xradio.readthedocs.io/en/stable/image_data/schema.html).
The v3 example uses right ascension and declination at each pixel center.
Both use [xarray dimension names](https://docs.xarray.dev/en/stable/internals/zarr-encoding-spec.html).
These small examples test the array conventions. They do not implement the entire XRADIO schema.

In this directory, run the following command in a Python environment with `numpy==2.5.5`,
`zarr==3.4.2` and `numcodecs==0.17.1`. It replaces the two generated groups and the JSON file.

```sh
python - <<'PY'
import json
from pathlib import Path
import numpy as np
import zarr

def save(group, name, data, dims, units=None, chunks="auto", **attrs):
    settings = {}
    if units is not None:
        attrs["units"] = units
    if group.metadata.zarr_format == 2:
        attrs["_ARRAY_DIMENSIONS"] = dims
    else:
        settings["dimension_names"] = dims
    group.create_array(name, data=np.array(data), chunks=chunks, attributes=attrs, **settings)

sky = zarr.open_group("sky.zarr", mode="w", zarr_format=2,
                      attributes={"telescope": "Synthetic", "coordinate_system_info": {"projection": "SIN"}})
dims = ["time", "frequency", "polarization", "l", "m"]
values = np.arange(72, dtype="<f4").reshape(1, 3, 2, 4, 3) * 0.5 - 12
save(sky, "SKY", values, dims, "Jy/beam", (1, 1, 1, 2, 3), long_name="Sky brightness")
save(sky, "time", [60000.0], ["time"], "d", scale="utc")
save(sky, "frequency", [1.420e9, 1.419e9, 1.417e9], ["frequency"], "Hz", observer="lsrk")
save(sky, "polarization", np.array(["RR", "LL"], dtype="<U2"), ["polarization"])
save(sky, "l", [0.02, 0.01, 0.0, -0.01], ["l"], "rad")
save(sky, "m", [-0.01, 0.0, 0.01], ["m"], "rad")

optical = zarr.open_group("equatorial.zarr", mode="w", zarr_format=3)
flux = np.arange(24, dtype="<i2").reshape(2, 3, 4) - 5
save(optical, "flux", flux, ["wavelength", "dec", "ra"], "mJy", (1, 3, 2))
save(optical, "ra", [1.0, 0.5, 0.0, 359.5], ["ra"], "deg", long_name="Right ascension")
save(optical, "dec", [-2., -1., 0.], ["dec"], "deg")
save(optical, "wavelength", [500., 550.], ["wavelength"], "nm")

radio = zarr.open_group("sky.zarr", mode="r")["SKY"]
optical = zarr.open_group("equatorial.zarr", mode="r")["flux"]
expected = {
    "radioPlane": radio[0, 1, 1, 1:4, 1:3].T.tolist(),
    "radioSpectrum": radio[0, :, 1, 1, 2].tolist(),
    "radioPositionFrequency": radio[0, :, 0, :, 1].tolist(),
    "opticalPlane": optical[1, 1:, :2].tolist()
}
Path("oracle.json").write_text(json.dumps(expected, indent=2) + "\n")
PY
../../../node_modules/.bin/biome format --write oracle.json equatorial.zarr
```

The radio plane fixes frequency and polarization at index 1. Display `l` horizontally and `m`
vertically. The spectrum varies frequency at polarization 1, `l` index 1 and `m` index 2. The
position versus frequency plane fixes polarization 0 and `m` index 1. The optical plane fixes
wavelength 1 and displays the first two columns of the last two rows.

## XRADIO 1.4.0

The small `xradio.zarr` group is an original generated fixture validated by
`xradio.image.check_image` against image schema 0.0.4. It has no observational data.
Reproduce it in a scratch directory with Python 3.12, xradio 1.4.0, xarray
2026.12.0, zarr 3.4.2, NumPy, Astropy and Dask. The masked sample is 43.
A 4 × 3 sky plane uses l as the horizontal dimension, m as the vertical dimension.

```python
from xradio.image import make_empty_sky_image,check_image
import numpy as np,xarray as xr,sys
d=make_empty_sky_image([1.0,0.5],[4,3],[0.0001,0.0002],[1e9,1.001e9],['I','Q'],[60000.],do_sky_coords=False)
axes=['time','frequency','polarization','l','m']
a=np.arange(48,dtype=np.float32).reshape((1,2,2,4,3))
d['SKY']=xr.DataArray(a,dims=axes,attrs={'type':'sky','units':'Jy/beam','flag':'FLAG_SKY','beam_fit_params':'BEAM_FIT_PARAMS_SKY'})
d['FLAG_SKY']=xr.DataArray(a==43,dims=axes,attrs={'type':'flag'})
d['BEAM_FIT_PARAMS_SKY']=xr.DataArray(np.tile([0.001,0.0005,0.2],(1,2,2,1)),dims=axes[:3]+['beam_params_label'],attrs={'type':'beam_fit_params_sky','units':'rad'})
d.attrs['data_groups']['base']={'sky':'SKY','flag':'FLAG_SKY'}
print(check_image(d))
d.to_zarr('xradio.zarr',zarr_format=2,mode='w',consolidated=False)
```
