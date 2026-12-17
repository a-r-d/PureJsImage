# PureJsImage registry submission data

Reviewed on 2026-12-12 for PureJsImage 0.21.0. The research resource and
bio.tools records already exist. Update those entries in place. This file and
the accompanying JSON describe proposed changes only.

Check the version, release date, and release URLs again if a newer PureJsImage release is published before submission.

## Shared project data

| Field | Value |
| --- | --- |
| Name | PureJsImage |
| Homepage | https://purejsimage.com/ |
| Source repository | https://github.com/PureJsImage/PureJsImage |
| Issue tracker | https://github.com/PureJsImage/PureJsImage/issues |
| npm package | https://www.npmjs.com/package/purejsimage/v/0.21.0 |
| Version | 0.21.0 |
| Release date | 2026-12-12 |
| Repository created | 2026-08-06 |
| First npm publication (UTC) | 2026-08-07 |
| License | MIT |
| Author and maintainer | Aaron Decker |
| Author website | https://www.ard.ninja |
| Source language | TypeScript |
| Runtime language | JavaScript |
| Platforms | Node.js 22 or newer and modern browsers |
| Operating systems | Linux, Windows, Mac |
| User guides | https://purejsimage.com/guides/ |
| API documentation | https://purejsimage.com/api/ |
| Scientific formats | https://purejsimage.com/scientific-formats/ |
| Citation instructions | https://github.com/PureJsImage/PureJsImage/blob/main/CITATION.cff |
| Release notes | https://github.com/PureJsImage/PureJsImage/releases/tag/v0.21.0 |

### Short description

PureJsImage is a strict TypeScript library for image codecs and low-memory raster processing in Node.js and modern browsers.

### Scientific description

PureJsImage is a free, open-source TypeScript library for decoding, inspecting, processing, and converting ordinary images and scientific rasters in Node.js and modern browsers. It provides explicit readers for microscopy, whole-slide pathology, medical imaging, electron microscopy, spectroscopy, hyperspectral, and multidimensional array formats. These include OME-TIFF, OME-Zarr, Aperio SVS, DICOM, NIfTI, MRC/CCP4, NRRD, DigitalMicrograph, EMD, ENVI, and FITS. Range-backed readers can request selected regions, tiles, volume planes, and metadata while preserving native numeric samples where supported. The default package has no runtime dependencies. Optional JPEG and PNG WebAssembly accelerators require explicit registration.

### Keywords

- image processing
- scientific imaging
- bioimaging
- microscopy
- whole-slide imaging
- OME-TIFF
- OME-Zarr
- DICOM
- NIfTI
- electron microscopy
- raster processing
- image format conversion
- TypeScript
- JavaScript
- Node.js
- browser

### Values that must not be invented

- Contact email: use the email associated with the submitter's registry account if a form requires one.
- ORCID: leave blank unless Aaron Decker supplies and confirms an ORCID.
- Publication or DOI: `https://doi.org/10.5281/zenodo.25130571` (PureJsImage 0.21.0).
- [Research resource](https://scicrunch.org/resolver/SCR_028874) · PureJsImage (RRID:SCR_028874).
- [bio.tools](https://bio.tools/purejsimage) · purejsimage.

## SciCrunch RRID

The [registry record](https://rrid.site/data/record/nlx_144509-1/SCR_028874/resolver?i=rrid%3Ascr_028874)
dates from 2026-08-25 and links the repository and website. Use the assigned
identifier for the software. Use the release DOI for a specific version.

Use these values:

| Field | Proposed value |
| --- | --- |
| Resource name | PureJsImage |
| Resource URL | https://purejsimage.com/ |
| Description | Use the scientific description above. |
| Resource type | Select the closest available software resource or software library type. |
| Alternate names | purejsimage; Pure JS Image |
| Repository | https://github.com/PureJsImage/PureJsImage |
| License | MIT |
| Developer | Aaron Decker |
| Current version | 0.21.0 |
| Keywords | Use the keywords above. |

## Update the existing bio.tools record

The [public record](https://bio.tools/api/tool/purejsimage?format=json) still
listed 0.16.0 on 2026-12-12. Compare the [proposed fields](./biotools-purejsimage.json)
with the live entry. Preserve curator changes and earlier releases. Check the
release [DOI](https://api.datacite.org/dois/10.5281/zenodo.25130571), download
URLs and RRID before saving. Validate in the editor before publication.

Review these fields in the form:

| bio.tools group | Proposed value |
| --- | --- |
| Summary | Name, scientific description, homepage, version 0.21.0 |
| Tool type | Library |
| Topics | Bioimaging; Imaging; Electron microscopy |
| Functions | Formatting; Data handling; Image analysis; Microscope image visualisation |
| Inputs | Image and Image metadata in DICOM, TIFF, OME-TIFF, PNG, Zarr, and NIFTI formats |
| Outputs | Image and Image metadata in PNG and TIFF formats |
| Operating systems | Linux; Windows; Mac |
| Language | TypeScript |
| License | MIT |
| Cost | Free of charge |
| Accessibility | Open access |
| Links | Repository; Issue tracker |
| Downloads | npm software package; tagged source archive |
| Documentation | General guides; API documentation; citation instructions; release notes; installation instructions |
| Credit | Aaron Decker as developer, maintainer, documentor, provider, and primary contact |
| Publications | `https://doi.org/10.5281/zenodo.25130571` (PureJsImage 0.21.0) |
| Other IDs | RRID:SCR_028874 |

The current bio.tools editor publishes when Save is selected. It does not provide normal draft storage, so review every tab and use Validate before Save. Exporting JSON is the safe way to preserve a draft.

## BIII submission

Registry: https://biii.eu/

Curation guide: https://biii.eu/howtocurate

The BIII search returned no PureJsImage result on 2026-12-12. Repeat the registry search immediately before creating a record.

### Core record

| Field | Proposed value |
| --- | --- |
| Name | PureJsImage |
| Description | Use the BIII description below. |
| Implementation type | Collection |
| Author | Decker, Aaron |
| Entry point | https://purejsimage.com/ |
| Download or source page | https://github.com/PureJsImage/PureJsImage |
| Version | 0.21.0 |
| License openness | Free and open source |
| Exact license | MIT license |
| Programming language | TypeScript if available, otherwise JavaScript |
| Execution platform | Linux; Mac; Windows |
| Interaction level | Automated |
| Dimensions | 2D; 3D; Multi-channel; time-series |
| Image | https://purejsimage.com/assets/readme/scientific-explorer.jpg |

### BIII description

PureJsImage is a TypeScript image-processing and format-I/O library for Node.js and modern browsers. It reads ordinary images and scientific raster formats used in microscopy, whole-slide pathology, medical imaging, and electron microscopy. Supported reader families include OME-TIFF, OME-Zarr, Aperio SVS, DICOM, NIfTI, MRC/CCP4, NRRD, DigitalMicrograph, EMD, and other instrument formats.

Its scientific API preserves native numeric samples and labeled axes. Range-backed readers can fetch selected regions, tiles, volume planes, and metadata where the source format permits it. The package also provides image transforms, format conversion, and browser examples for scientific image viewing. Support boundaries are documented per format.

### BIII classifications

Select exact matching terms in the registry picker when available:

- Functions: Formatting, Data handling, Image analysis, Microscope image visualisation.
- Topics: Bioimaging, Imaging, Electron microscopy.
- Additional keywords: OME-TIFF, OME-Zarr, whole-slide imaging, DICOM, NIfTI, native numeric raster, HTTP Range.
- Uses: format conversion, visualization, metadata extraction, remote access, whole-slide imaging, raster processing.

Do not add a biological term just to fill the field. PureJsImage is general image infrastructure and does not target one organism, tissue, or biological structure.

### BIII links

- Documentation: https://purejsimage.com/guides/
- API: https://purejsimage.com/api/
- Scientific formats: https://purejsimage.com/scientific-formats/
- Scientific examples: https://purejsimage.com/scientific/
- Whole-slide imaging: https://purejsimage.com/wsi/
- OME-Zarr: https://purejsimage.com/ome-zarr/
- TIFF comparison: https://purejsimage.com/tiff-comparison/
- Repository: https://github.com/PureJsImage/PureJsImage
- Issue tracker: https://github.com/PureJsImage/PureJsImage/issues

Use `https://doi.org/10.5281/zenodo.25130571` as the implementation DOI. Leave the reference
publication and biological term fields empty. Use RRID:SCR_028874 and bio.tools ID purejsimage
where BIII offers matching identifier fields.

## Controlled vocabulary references

These current EDAM terms are used in the bio.tools JSON and can also guide the BIII picker:

| Kind | Term | URI |
| --- | --- | --- |
| Data | Image | http://edamontology.org/data_2968 |
| Data | Image metadata | http://edamontology.org/data_3546 |
| Format | DICOM format | http://edamontology.org/format_3548 |
| Format | TIFF | http://edamontology.org/format_3591 |
| Format | OME-TIFF | http://edamontology.org/format_3727 |
| Format | PNG | http://edamontology.org/format_3603 |
| Format | Zarr | http://edamontology.org/format_3915 |
| Format | NIFTI format | http://edamontology.org/format_4001 |
| Operation | Formatting | http://edamontology.org/operation_0335 |
| Operation | Data handling | http://edamontology.org/operation_2409 |
| Operation | Image analysis | http://edamontology.org/operation_3443 |
| Operation | Microscope image visualisation | http://edamontology.org/operation_3552 |
| Topic | Imaging | http://edamontology.org/topic_3382 |
| Topic | Bioimaging | http://edamontology.org/topic_3383 |
| Topic | Electron microscopy | http://edamontology.org/topic_0611 |

## Final submission boundary

Signing in, accepting terms, completing CAPTCHA or identity checks, and pressing a control that publishes or submits a record must be done in the user's visible Firefox session. Review all generated text and controlled vocabulary selections immediately before that final action.
