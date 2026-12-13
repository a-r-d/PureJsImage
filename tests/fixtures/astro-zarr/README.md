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
