import { invalidInput, unsupportedOperation } from '../errors.ts'
import type { Av1SequenceHeader } from './av1.ts'
import { Av1CoefficientDecoder } from './av1-coeff.ts'
import { applyAv1FilmGrain, estimateAv1FilmGrainWorkingBytes } from './av1-film-grain.ts'
import type { Av1Frame, Av1FrameHeader, Av1Tile } from './av1-frame.ts'
import {
  type Av1AnimationContext,
  Av1InterModes,
  type Av1MotionField,
  createAv1MotionField,
  loadAnimationCdfs,
  retainAv1Motion,
} from './av1-inter.ts'
import {
  blendAv1InterIntra,
  blendAv1Overlap,
  predictAv1InterPlane,
  predictAv1Neighbor,
  predictAv1ScaledPlane,
  predictAv1WarpPlane,
} from './av1-inter-predict.ts'
import { av1MotionAt } from './av1-motion-detail.ts'
import {
  colorMapDefaults,
  paletteSizeDefaults,
  paletteUvModeDefaults,
  paletteYModeDefaults,
} from './av1-palette-cdfs.ts'
import {
  type Av1FilterPlane,
  type Av1PostFilterState,
  type Av1RestorationPlaneState,
  type Av1RestorationState,
  applyAv1DeblockAndCdef,
  applyAv1LoopFilter,
  applyAv1LoopRestoration,
  applyAv1PostFilters,
  av1HasCdef,
  av1HasLoopFilter,
  createAv1CdefRowFilter,
  createAv1RestorationBandFilter,
  estimateCdefWorkingBytes,
  validateRestorationState,
} from './av1-post-filter.ts'
import { Av1SymbolDecoder } from './av1-symbol.ts'
import { inverseTransform, transformSizeContext } from './av1-transform.ts'
import {
  type NclxHdrToneMap,
  nclxFromLinear,
  nclxHdrToLinear,
  nclxLumaCoefficients,
  nclxToLinear,
  writeNclxHdrLinearToneMappedRgba,
  writeNclxHdrToneMappedRgba,
} from './icc.ts'

const cdf = (values: readonly number[]): Uint16Array => new Uint16Array(values)
const segmentIdDefaults = [
  [5622, 7893, 16093, 18233, 27809, 28373, 32533, 32768, 0],
  [14274, 18230, 22557, 24935, 29980, 30851, 32344, 32768, 0],
  [27527, 28487, 28723, 28890, 32397, 32647, 32679, 32768, 0],
] as const

const segmentFeatureNames = [
  'alternate quantizer',
  'vertical luma loop filter',
  'horizontal luma loop filter',
  'U loop filter',
  'V loop filter',
  'reference frame',
  'skip',
  'global motion',
] as const

const negDeinterleave = (difference: number, reference: number, maximum: number): number => {
  if (reference === 0) return difference
  if (reference >= maximum - 1) return maximum - difference - 1
  if (2 * reference < maximum) {
    if (difference <= 2 * reference) {
      return (difference & 1) === 1
        ? reference + ((difference + 1) >> 1)
        : reference - (difference >> 1)
    }
    return difference
  }
  if (difference <= 2 * (maximum - reference - 1)) {
    return (difference & 1) === 1
      ? reference + ((difference + 1) >> 1)
      : reference - (difference >> 1)
  }
  return maximum - difference - 1
}

const edgePartitionCdf = (
  partitionCdf: Uint16Array,
  size: number,
  direction: 'horizontal' | 'vertical',
): Uint16Array => {
  const probability = (symbol: number): number =>
    (partitionCdf[symbol] ?? 0) - (partitionCdf[symbol - 1] ?? 0)
  const splitProbability =
    direction === 'horizontal'
      ? probability(2) +
        probability(3) +
        probability(4) +
        probability(6) +
        probability(7) +
        (size === 128 ? 0 : probability(9))
      : probability(1) +
        probability(3) +
        probability(4) +
        probability(5) +
        probability(6) +
        (size === 128 ? 0 : probability(8))
  return cdf([32768 - splitProbability, 32768, 0])
}

const partitionDefaults = new Map<number, readonly (readonly number[])[]>([
  [
    8,
    [
      [19132, 25510, 30392, 32768, 0],
      [13928, 19855, 28540, 32768, 0],
      [12522, 23679, 28629, 32768, 0],
      [9896, 18783, 25853, 32768, 0],
    ],
  ],
  [
    16,
    [
      [15597, 20929, 24571, 26706, 27664, 28821, 29601, 30571, 31902, 32768, 0],
      [7925, 11043, 16785, 22470, 23971, 25043, 26651, 28701, 29834, 32768, 0],
      [5414, 13269, 15111, 20488, 22360, 24500, 25537, 26336, 32117, 32768, 0],
      [2662, 6362, 8614, 20860, 23053, 24778, 26436, 27829, 31171, 32768, 0],
    ],
  ],
  [
    32,
    [
      [18462, 20920, 23124, 27647, 28227, 29049, 29519, 30178, 31544, 32768, 0],
      [7689, 9060, 12056, 24992, 25660, 26182, 26951, 28041, 29052, 32768, 0],
      [6015, 9009, 10062, 24544, 25409, 26545, 27071, 27526, 32047, 32768, 0],
      [1394, 2208, 2796, 28614, 29061, 29466, 29840, 30185, 31899, 32768, 0],
    ],
  ],
  [
    64,
    [
      [20137, 21547, 23078, 29566, 29837, 30261, 30524, 30892, 31724, 32768, 0],
      [6732, 7490, 9497, 27944, 28250, 28515, 28969, 29630, 30104, 32768, 0],
      [5945, 7663, 8348, 28683, 29117, 29749, 30064, 30298, 32238, 32768, 0],
      [870, 1212, 1487, 31198, 31394, 31574, 31743, 31881, 32332, 32768, 0],
    ],
  ],
  [
    128,
    [
      [27899, 28219, 28529, 32484, 32539, 32619, 32639, 32768, 0],
      [6607, 6990, 8268, 32060, 32219, 32338, 32371, 32768, 0],
      [5429, 6676, 7122, 32027, 32227, 32531, 32582, 32768, 0],
      [711, 966, 1172, 32448, 32538, 32617, 32664, 32768, 0],
    ],
  ],
])

const keyframeModeDefaults = [
  [
    [15588, 17027, 19338, 20218, 20682, 21110, 21825, 23244, 24189, 28165, 29093, 30466, 32768, 0],
    [12016, 18066, 19516, 20303, 20719, 21444, 21888, 23032, 24434, 28658, 30172, 31409, 32768, 0],
    [10052, 10771, 22296, 22788, 23055, 23239, 24133, 25620, 26160, 29336, 29929, 31567, 32768, 0],
    [14091, 15406, 16442, 18808, 19136, 19546, 19998, 22096, 24746, 29585, 30958, 32462, 32768, 0],
    [12122, 13265, 15603, 16501, 18609, 20033, 22391, 25583, 26437, 30261, 31073, 32475, 32768, 0],
  ],
  [
    [10023, 19585, 20848, 21440, 21832, 22760, 23089, 24023, 25381, 29014, 30482, 31436, 32768, 0],
    [5983, 24099, 24560, 24886, 25066, 25795, 25913, 26423, 27610, 29905, 31276, 31794, 32768, 0],
    [7444, 12781, 20177, 20728, 21077, 21607, 22170, 23405, 24469, 27915, 29090, 30492, 32768, 0],
    [8537, 14689, 15432, 17087, 17408, 18172, 18408, 19825, 24649, 29153, 31096, 32210, 32768, 0],
    [7543, 14231, 15496, 16195, 17905, 20717, 21984, 24516, 26001, 29675, 30981, 31994, 32768, 0],
  ],
  [
    [12613, 13591, 21383, 22004, 22312, 22577, 23401, 25055, 25729, 29538, 30305, 32077, 32768, 0],
    [9687, 13470, 18506, 19230, 19604, 20147, 20695, 22062, 23219, 27743, 29211, 30907, 32768, 0],
    [6183, 6505, 26024, 26252, 26366, 26434, 27082, 28354, 28555, 30467, 30794, 32086, 32768, 0],
    [10718, 11734, 14954, 17224, 17565, 17924, 18561, 21523, 23878, 28975, 30287, 32252, 32768, 0],
    [9194, 9858, 16501, 17263, 18424, 19171, 21563, 25961, 26561, 30072, 30737, 32463, 32768, 0],
  ],
  [
    [12602, 14399, 15488, 18381, 18778, 19315, 19724, 21419, 25060, 29696, 30917, 32409, 32768, 0],
    [8203, 13821, 14524, 17105, 17439, 18131, 18404, 19468, 25225, 29485, 31158, 32342, 32768, 0],
    [8451, 9731, 15004, 17643, 18012, 18425, 19070, 21538, 24605, 29118, 30078, 32018, 32768, 0],
    [7714, 9048, 9516, 16667, 16817, 16994, 17153, 18767, 26743, 30389, 31536, 32528, 32768, 0],
    [8843, 10280, 11496, 15317, 16652, 17943, 19108, 22718, 25769, 29953, 30983, 32485, 32768, 0],
  ],
  [
    [12578, 13671, 15979, 16834, 19075, 20913, 22989, 25449, 26219, 30214, 31150, 32477, 32768, 0],
    [9563, 13626, 15080, 15892, 17756, 20863, 22207, 24236, 25380, 29653, 31143, 32277, 32768, 0],
    [8356, 8901, 17616, 18256, 19350, 20106, 22598, 25947, 26466, 29900, 30523, 32261, 32768, 0],
    [10835, 11815, 13124, 16042, 17018, 18039, 18947, 22753, 24615, 29489, 30883, 32482, 32768, 0],
    [7618, 8288, 9859, 10509, 15386, 18657, 22903, 28776, 29180, 31355, 31802, 32593, 32768, 0],
  ],
] as const
const intraModeContexts = [0, 1, 2, 3, 4, 4, 4, 4, 3, 0, 1, 2, 0] as const
const uvModeDefaults = [
  [
    10407, 11208, 12900, 13181, 13823, 14175, 14899, 15656, 15986, 20086, 20995, 22455, 24212,
    32768, 0,
  ],
  [
    4532, 19780, 20057, 20215, 20428, 21071, 21199, 21451, 22099, 24228, 24693, 27032, 29472, 32768,
    0,
  ],
  [
    5273, 5379, 20177, 20270, 20385, 20439, 20949, 21695, 21774, 23138, 24256, 24703, 26679, 32768,
    0,
  ],
  [
    6740, 7167, 7662, 14152, 14536, 14785, 15034, 16741, 18371, 21520, 22206, 23389, 24182, 32768,
    0,
  ],
  [4987, 5368, 5928, 6068, 19114, 20315, 21857, 22253, 22411, 24911, 25380, 26027, 26376, 32768, 0],
  [5370, 6889, 7247, 7393, 9498, 21114, 21402, 21753, 21981, 24780, 25386, 26517, 27176, 32768, 0],
  [4816, 4961, 7204, 7326, 8765, 8930, 20169, 20682, 20803, 23188, 23763, 24455, 24940, 32768, 0],
  [6608, 6740, 8529, 9049, 9257, 9356, 9735, 18827, 19059, 22336, 23204, 23964, 24793, 32768, 0],
  [5998, 7419, 7781, 8933, 9255, 9549, 9753, 10417, 18898, 22494, 23139, 24764, 25989, 32768, 0],
  [
    10660, 11298, 12550, 12957, 13322, 13624, 14040, 15004, 15534, 20714, 21789, 23443, 24861,
    32768, 0,
  ],
  [
    10522, 11530, 12552, 12963, 13378, 13779, 14245, 15235, 15902, 20102, 22696, 23774, 25838,
    32768, 0,
  ],
  [
    10099, 10691, 12639, 13049, 13386, 13665, 14125, 15163, 15636, 19676, 20474, 23519, 25208,
    32768, 0,
  ],
  [3144, 5087, 7382, 7504, 7593, 7690, 7801, 8064, 8232, 9248, 9875, 10521, 29048, 32768, 0],
] as const
const uvModeNoCflDefaults = [
  [22631, 24152, 25378, 25661, 25986, 26520, 27055, 27923, 28244, 30059, 30941, 31961, 32768, 0],
  [9513, 26881, 26973, 27046, 27118, 27664, 27739, 27824, 28359, 29505, 29800, 31796, 32768, 0],
  [9845, 9915, 28663, 28704, 28757, 28780, 29198, 29822, 29854, 30764, 31777, 32029, 32768, 0],
  [13639, 13897, 14171, 25331, 25606, 25727, 25953, 27148, 28577, 30612, 31355, 32493, 32768, 0],
  [9764, 9835, 9930, 9954, 25386, 27053, 27958, 28148, 28243, 31101, 31744, 32363, 32768, 0],
  [11825, 13589, 13677, 13720, 15048, 29213, 29301, 29458, 29711, 31161, 31441, 32550, 32768, 0],
  [14175, 14399, 16608, 16821, 17718, 17775, 28551, 30200, 30245, 31837, 32342, 32667, 32768, 0],
  [12885, 13038, 14978, 15590, 15673, 15748, 16176, 29128, 29267, 30643, 31961, 32461, 32768, 0],
  [12026, 13661, 13874, 15305, 15490, 15726, 15995, 16273, 28443, 30388, 30767, 32416, 32768, 0],
  [19052, 19840, 20579, 20916, 21150, 21467, 21885, 22719, 23174, 28861, 30379, 32175, 32768, 0],
  [18627, 19649, 20974, 21219, 21492, 21816, 22199, 23119, 23527, 27053, 31397, 32148, 32768, 0],
  [17026, 19004, 19997, 20339, 20586, 21103, 21349, 21907, 22482, 25896, 26541, 31819, 32768, 0],
  [12124, 13759, 14959, 14992, 15007, 15051, 15078, 15166, 15255, 15753, 16039, 16606, 32768, 0],
] as const
const angleDeltaDefaults = [
  [2180, 5032, 7567, 22776, 26989, 30217, 32768, 0],
  [2301, 5608, 8801, 23487, 26974, 30330, 32768, 0],
  [3780, 11018, 13699, 19354, 23083, 31286, 32768, 0],
  [4581, 11226, 15147, 17138, 21834, 28397, 32768, 0],
  [1737, 10927, 14509, 19588, 22745, 28823, 32768, 0],
  [2664, 10176, 12485, 17650, 21600, 30495, 32768, 0],
  [2240, 11096, 15453, 20341, 22561, 28917, 32768, 0],
  [3605, 10428, 12459, 17676, 21244, 30655, 32768, 0],
] as const
const skipDefaults = [
  [31671, 32768, 0],
  [16515, 32768, 0],
  [4576, 32768, 0],
] as const
const filterIntraModeDefault = [8949, 12776, 17211, 29558, 32768, 0] as const
const intraTxTypeDefaults = [
  [1535, 8035, 9461, 12751, 23467, 27825, 32768, 0],
  [564, 3335, 9709, 10870, 18143, 28094, 32768, 0],
  [672, 3247, 3676, 11982, 19415, 23127, 32768, 0],
  [5279, 13885, 15487, 18044, 23527, 30252, 32768, 0],
  [4423, 6074, 7985, 10416, 25693, 29298, 32768, 0],
  [1486, 4241, 9460, 10662, 16456, 27694, 32768, 0],
  [439, 2838, 3522, 6737, 18058, 23754, 32768, 0],
  [1190, 4233, 4855, 11670, 20281, 24377, 32768, 0],
  [1045, 4312, 8647, 10159, 18644, 29335, 32768, 0],
  [202, 3734, 4747, 7298, 17127, 24016, 32768, 0],
  [447, 4312, 6819, 8884, 16010, 23858, 32768, 0],
  [277, 4369, 5255, 8905, 16465, 22271, 32768, 0],
  [3409, 5436, 10599, 15599, 19687, 24040, 32768, 0],
] as const
const intraTxType8x8Defaults = [
  [1870, 13742, 14530, 16498, 23770, 27698, 32768, 0],
  [326, 8796, 14632, 15079, 19272, 27486, 32768, 0],
  [484, 7576, 7712, 14443, 19159, 22591, 32768, 0],
  [1126, 15340, 15895, 17023, 20896, 30279, 32768, 0],
  [655, 4854, 5249, 5913, 22099, 27138, 32768, 0],
  [1299, 6458, 8885, 9290, 14851, 25497, 32768, 0],
  [311, 5295, 5552, 6885, 16107, 22672, 32768, 0],
  [883, 8059, 8270, 11258, 17289, 21549, 32768, 0],
  [741, 7580, 9318, 10345, 16688, 29046, 32768, 0],
  [110, 7406, 7915, 9195, 16041, 23329, 32768, 0],
  [363, 7974, 9357, 10673, 15629, 24474, 32768, 0],
  [153, 7647, 8112, 9936, 15307, 19996, 32768, 0],
  [3511, 6332, 11165, 15335, 19323, 23594, 32768, 0],
] as const
const intraTxType16x16Defaults = [
  [1127, 12814, 22772, 27483, 32768, 0],
  [145, 6761, 11980, 26667, 32768, 0],
  [362, 5887, 11678, 16725, 32768, 0],
  [385, 15213, 18587, 30693, 32768, 0],
  [25, 2914, 23134, 27903, 32768, 0],
  [60, 4470, 11749, 23991, 32768, 0],
  [37, 3332, 14511, 21448, 32768, 0],
  [157, 6320, 13036, 17439, 32768, 0],
  [119, 6719, 12906, 29396, 32768, 0],
  [47, 5537, 12576, 21499, 32768, 0],
  [269, 6076, 11258, 23115, 32768, 0],
  [83, 5615, 12001, 17228, 32768, 0],
  [1968, 5556, 12023, 18547, 32768, 0],
] as const
const reducedIntraTxTypeDefault = [6554, 13107, 19661, 26214, 32768, 0] as const
const intraTxTypes = [9, 0, 10, 11, 3, 1, 2] as const
const intraTxTypes16x16 = [9, 0, 3, 1, 2] as const
const interTxTypes = [9, 10, 11, 12, 13, 14, 15, 0, 1, 2, 4, 5, 3, 6, 7, 8] as const
const interTxTypes16x16 = [9, 10, 11, 0, 1, 2, 4, 5, 3, 6, 7, 8] as const
const interTxTypesReduced = [9, 0] as const
const modeToTransform = [0, 1, 2, 0, 3, 1, 2, 2, 1, 3, 1, 2, 3, 0] as const
// Rows and columns index log2(width) and log2(height), starting at 4.
const filterIntraProbability = [
  [4621, 6743, 12770],
  [5893, 7866, 12551, 20229],
  [10368, 9394, 12408, 14301],
  [undefined, 18101, 12756, 22343],
] as const
const filterModeToDirection = [0, 1, 2, 6, 0] as const
const filterIntraTaps = [
  [
    [-6, 10, 0, 0, 0, 12, 0],
    [-5, 2, 10, 0, 0, 9, 0],
    [-3, 1, 1, 10, 0, 7, 0],
    [-3, 1, 1, 2, 10, 5, 0],
    [-4, 6, 0, 0, 0, 2, 12],
    [-3, 2, 6, 0, 0, 2, 9],
    [-3, 2, 2, 6, 0, 2, 7],
    [-3, 1, 2, 2, 6, 3, 5],
  ],
  [
    [-10, 16, 0, 0, 0, 10, 0],
    [-6, 0, 16, 0, 0, 6, 0],
    [-4, 0, 0, 16, 0, 4, 0],
    [-2, 0, 0, 0, 16, 2, 0],
    [-10, 16, 0, 0, 0, 0, 10],
    [-6, 0, 16, 0, 0, 0, 6],
    [-4, 0, 0, 16, 0, 0, 4],
    [-2, 0, 0, 0, 16, 0, 2],
  ],
  [
    [-8, 8, 0, 0, 0, 16, 0],
    [-8, 0, 8, 0, 0, 16, 0],
    [-8, 0, 0, 8, 0, 16, 0],
    [-8, 0, 0, 0, 8, 16, 0],
    [-4, 4, 0, 0, 0, 0, 16],
    [-4, 0, 4, 0, 0, 0, 16],
    [-4, 0, 0, 4, 0, 0, 16],
    [-4, 0, 0, 0, 4, 0, 16],
  ],
  [
    [-2, 8, 0, 0, 0, 10, 0],
    [-1, 3, 8, 0, 0, 6, 0],
    [-1, 2, 3, 8, 0, 4, 0],
    [0, 1, 2, 3, 8, 2, 0],
    [-1, 4, 0, 0, 0, 3, 10],
    [-1, 3, 4, 0, 0, 4, 6],
    [-1, 2, 3, 4, 0, 4, 4],
    [-1, 2, 2, 3, 4, 3, 3],
  ],
  [
    [-12, 14, 0, 0, 0, 14, 0],
    [-10, 0, 14, 0, 0, 12, 0],
    [-9, 0, 0, 14, 0, 11, 0],
    [-8, 0, 0, 0, 14, 10, 0],
    [-10, 12, 0, 0, 0, 0, 14],
    [-9, 1, 12, 0, 0, 0, 12],
    [-8, 0, 0, 12, 0, 1, 11],
    [-7, 0, 0, 1, 12, 1, 9],
  ],
] as const
// Pair the two outputs in each column. At 12 bits each dot product is
// between -12 * 4095 and 28 * 4095, so a biased low field fits in 18 bits.
// Their packed sum is an exact integer even at the highest supported depth.
const filterIntraRowPair = 1 << 18
const filterIntraPairBias = 1 << 16
const filterIntraPairTaps = filterIntraTaps.map((taps) =>
  Int32Array.from({ length: 28 }, (_, i) => {
    const column = Math.floor(i / 7)
    const tap = i % 7
    return (taps[column]?.[tap] ?? 0) + filterIntraRowPair * (taps[column + 4]?.[tap] ?? 0)
  }),
)
const modeToAngle = [0, 90, 180, 45, 135, 113, 157, 203, 67] as const
const directionalDerivatives = [
  0, 0, 0, 1023, 0, 0, 547, 0, 0, 372, 0, 0, 0, 0, 273, 0, 0, 215, 0, 0, 178, 0, 0, 151, 0, 0, 132,
  0, 0, 116, 0, 0, 102, 0, 0, 0, 90, 0, 0, 80, 0, 0, 71, 0, 0, 64, 0, 0, 57, 0, 0, 51, 0, 0, 45, 0,
  0, 0, 40, 0, 0, 35, 0, 0, 31, 0, 0, 27, 0, 0, 23, 0, 0, 19, 0, 0, 15, 0, 0, 0, 0, 11, 0, 0, 7, 0,
  0, 3, 0, 0,
] as const
const intraEdgeKernels = [
  [0, 4, 8, 4, 0],
  [0, 5, 6, 5, 0],
  [2, 4, 4, 4, 2],
] as const

const intraEdgeStrength = (size: number, delta: number, smooth: boolean): number => {
  const distance = Math.abs(delta)
  if (smooth) {
    if (size <= 8) return distance >= 64 ? 2 : distance >= 40 ? 1 : 0
    if (size <= 16) return distance >= 48 ? 2 : distance >= 20 ? 1 : 0
    if (size <= 24) return distance >= 4 ? 3 : 0
    return 3
  }
  if (size <= 8) return distance >= 56 ? 1 : 0
  if (size <= 16) return distance >= 40 ? 1 : 0
  if (size <= 24) return distance >= 32 ? 3 : distance >= 16 ? 2 : distance >= 8 ? 1 : 0
  if (size <= 32) return distance >= 32 ? 3 : distance >= 4 ? 2 : 1
  return 3
}

const filterIntraEdge = (
  samples: Uint16Array,
  corner: number,
  count: number,
  strength: number,
): void => {
  const kernel = intraEdgeKernels[strength - 1]
  if (!kernel || count < 1) return
  const length = Math.min(count, samples.length)
  let farLeft = corner
  let left = corner
  let center = samples[0] ?? corner
  const last = samples[length - 1] ?? corner
  let right = length > 1 ? (samples[1] ?? last) : last
  const [outer, inner, middle] = kernel
  for (let i = 0; i < length; i += 1) {
    const farRight = i + 2 < length ? (samples[i + 2] ?? last) : last
    samples[i] = (outer * (farLeft + farRight) + inner * (left + right) + middle * center + 8) >> 4
    farLeft = left
    left = center
    center = right
    right = farRight
  }
}

const upsampleIntraEdge = (
  samples: Uint16Array,
  length: number,
  corner: number,
  maximum: number,
  output: Uint16Array,
): void => {
  output[0] = corner
  let farLeft = corner
  let left = corner
  for (let index = 0; index < length; index += 1) {
    const center = samples[index] ?? corner
    const right = index + 1 < length ? (samples[index + 1] ?? center) : center
    const value = 9 * (left + center) - farLeft - right
    output[index * 2 + 1] = Math.max(0, Math.min(maximum, (value + 8) >> 4))
    output[index * 2 + 2] = center
    farLeft = left
    left = center
  }
}
const interpolateIntraEdge = (
  samples: Uint16Array,
  last: number,
  index: number,
  weight: number,
  corner: number,
): number => {
  const a = index < 0 ? corner : (samples[Math.min(index, last)] ?? corner)
  const b = index < -1 ? corner : (samples[Math.min(index + 1, last)] ?? corner)
  return (a * (32 - weight) + b * weight + 16) >> 5
}

const smoothWeights = new Map<number, readonly number[]>([
  [4, [255, 149, 85, 64]],
  [8, [255, 197, 146, 105, 73, 50, 37, 32]],
  [16, [255, 225, 196, 170, 145, 123, 102, 84, 68, 54, 43, 33, 26, 20, 17, 16]],
  [
    32,
    [
      255, 240, 225, 210, 196, 182, 169, 157, 145, 133, 122, 111, 101, 92, 83, 74, 66, 59, 52, 45,
      39, 34, 29, 25, 21, 17, 14, 12, 10, 9, 8, 8,
    ],
  ],
  [
    64,
    [
      255, 248, 240, 233, 225, 218, 210, 203, 196, 189, 182, 176, 169, 163, 156, 150, 144, 138, 133,
      127, 121, 116, 111, 106, 101, 96, 91, 86, 82, 77, 73, 69, 65, 61, 57, 54, 50, 47, 44, 41, 38,
      35, 32, 29, 27, 25, 22, 20, 18, 16, 15, 13, 12, 10, 9, 8, 7, 6, 6, 5, 5, 4, 4, 4,
    ],
  ],
])
const transformDepthDefaults = new Map<number, readonly (readonly number[])[]>([
  [
    8,
    [
      [19968, 32768, 0],
      [19968, 32768, 0],
      [24320, 32768, 0],
    ],
  ],
  [
    16,
    [
      [12272, 30172, 32768, 0],
      [12272, 30172, 32768, 0],
      [18677, 30848, 32768, 0],
    ],
  ],
  [
    32,
    [
      [12986, 15180, 32768, 0],
      [12986, 15180, 32768, 0],
      [24302, 25602, 32768, 0],
    ],
  ],
  [
    64,
    [
      [5782, 11475, 32768, 0],
      [5782, 11475, 32768, 0],
      [16803, 22759, 32768, 0],
    ],
  ],
])
const transformPartitionDefaults = [
  28581, 23846, 20847, 24315, 18196, 12133, 18791, 10887, 11005, 27179, 20004, 11281, 26549, 19308,
  14224, 28015, 21546, 14400, 28165, 22401, 16088,
] as const
const interTransformTypeDefaults = [
  [
    [
      4458, 5560, 7695, 9709, 13330, 14789, 17537, 20266, 21504, 22848, 23934, 25474, 27727, 28915,
      30631, 32768, 0,
    ],
    [
      1645, 2573, 4778, 5711, 7807, 8622, 10522, 15357, 17674, 20408, 22517, 25010, 27116, 28856,
      30749, 32768, 0,
    ],
    [
      2048, 4096, 6144, 8192, 10240, 12288, 14336, 16384, 18432, 20480, 22528, 24576, 26624, 28672,
      30720, 32768, 0,
    ],
    [
      2048, 4096, 6144, 8192, 10240, 12288, 14336, 16384, 18432, 20480, 22528, 24576, 26624, 28672,
      30720, 32768, 0,
    ],
  ],
  [
    [2731, 5461, 8192, 10923, 13653, 16384, 19115, 21845, 24576, 27307, 30037, 32768, 0],
    [2731, 5461, 8192, 10923, 13653, 16384, 19115, 21845, 24576, 27307, 30037, 32768, 0],
    [770, 2421, 5225, 12907, 15819, 18927, 21561, 24089, 26595, 28526, 30529, 32768, 0],
    [2731, 5461, 8192, 10923, 13653, 16384, 19115, 21845, 24576, 27307, 30037, 32768, 0],
  ],
  [
    [16384, 32768, 0],
    [4167, 32768, 0],
    [1998, 32768, 0],
    [748, 32768, 0],
  ],
] as const
const intrabcDefault = [30531, 32768, 0] as const
const motionVectorJointDefault = [4096, 11264, 19328, 32768, 0] as const
const motionVectorClassDefault = [
  28672, 30976, 31858, 32320, 32551, 32656, 32740, 32757, 32762, 32767, 32768, 0,
] as const
const motionVectorBitDefaults = [
  17408, 17920, 18944, 20480, 22528, 24576, 28672, 29952, 29952, 30720,
] as const
const cflSignDefault = [1418, 2123, 13340, 18405, 26972, 28343, 32294, 32768, 0] as const
const cflAlphaDefaults = [
  [
    7637, 20719, 31401, 32481, 32657, 32688, 32692, 32696, 32700, 32704, 32708, 32712, 32716, 32720,
    32724, 32768, 0,
  ],
  [
    14365, 23603, 28135, 31168, 32167, 32395, 32487, 32573, 32620, 32647, 32668, 32672, 32676,
    32680, 32684, 32768, 0,
  ],
  [
    11532, 22380, 28445, 31360, 32349, 32523, 32584, 32649, 32673, 32677, 32681, 32685, 32689,
    32693, 32697, 32768, 0,
  ],
  [
    26990, 31402, 32282, 32571, 32692, 32696, 32700, 32704, 32708, 32712, 32716, 32720, 32724,
    32728, 32732, 32768, 0,
  ],
  [
    17248, 26058, 28904, 30608, 31305, 31877, 32126, 32321, 32394, 32464, 32516, 32560, 32576,
    32593, 32622, 32768, 0,
  ],
  [
    14738, 21678, 25779, 27901, 29024, 30302, 30980, 31843, 32144, 32413, 32520, 32594, 32622,
    32656, 32660, 32768, 0,
  ],
] as const
const allZeroDefaults = [
  [31849, 5892, 12112, 21935, 20289, 27473, 32487, 7654, 19473, 29984, 9961, 30242, 32117],
  [30371, 7570, 13155, 20751, 20969, 27067, 32013, 5495, 17942, 28280, 16384, 16384, 16384],
  [29614, 9068, 12924, 19538, 17737, 24619, 30642, 4119, 16026, 25657, 16384, 16384, 16384],
  [26887, 6729, 10361, 17442, 15045, 22478, 29072, 2713, 11861, 20773, 16384, 16384, 16384],
] as const
const allZero8x8Defaults = [
  [31548, 1549, 10130, 16656, 18591, 26308, 32537, 5403, 18096, 30003, 16384, 16384, 16384],
  [31782, 1836, 10689, 17604, 21622, 27518, 32399, 4419, 16294, 28345, 16384, 16384, 16384],
  [31957, 3230, 11153, 18123, 20143, 26536, 31986, 3050, 14603, 25155, 16384, 16384, 16384],
  [31903, 2044, 7528, 14618, 16182, 24168, 31037, 2786, 11194, 20155, 16384, 16384, 16384],
] as const
const allZero16x16Defaults = [
  [29957, 5391, 18039, 23566, 22431, 25822, 32197, 3778, 15336, 28981, 16384, 16384, 16384],
  [31901, 10311, 18047, 24806, 23288, 27914, 32296, 4215, 15756, 28341, 16384, 16384, 16384],
  [32363, 10692, 19090, 24357, 24442, 28312, 32169, 3648, 15690, 26815, 16384, 16384, 16384],
  [32510, 8430, 17318, 24154, 23674, 28789, 32139, 3440, 13117, 22702, 16384, 16384, 16384],
] as const
const allZero32x32Defaults = [
  [17920, 1818, 7282, 25273, 10923, 31554, 32624, 1366, 15628, 30462, 146, 5132, 31657],
  [26726, 1045, 11703, 20590, 18554, 25970, 31938, 5583, 21313, 29390, 641, 22265, 31452],
  [30669, 3832, 11663, 18889, 19782, 23313, 31330, 5124, 18719, 28468, 3082, 20982, 29443],
  [31671, 2056, 11746, 16852, 18635, 24715, 31484, 4656, 16074, 24704, 1806, 14645, 25336],
] as const
const allZero64x64Defaults = [
  [6308, 117, 1638, 2161, 16384, 10923, 30247, 16384, 16384, 16384, 16384, 16384, 16384],
  [26584, 188, 8847, 24519, 22938, 30583, 32608, 16384, 16384, 16384, 16384, 16384, 16384],
  [28573, 3183, 17802, 25977, 26677, 27832, 32387, 16384, 16384, 16384, 16384, 16384, 16384],
  [31539, 8433, 20576, 27904, 27852, 30026, 32441, 16384, 16384, 16384, 16384, 16384, 16384],
] as const

export type Av1SampleArray = Uint8Array | Uint16Array

export interface Av1DecodedFrame {
  readonly chromaHeight: number
  readonly chromaYOrigin?: number
  readonly chromaStride: number
  readonly chromaWidth: number
  readonly height: number
  readonly yOrigin?: number
  readonly u: Av1SampleArray
  readonly v: Av1SampleArray
  readonly width: number
  readonly y: Av1SampleArray
  readonly yStride: number
}

interface Plane {
  // Logical offset of sample zero for the compact CfL border window.
  readonly origin?: number
  readonly data: Av1SampleArray
  readonly height: number
  readonly storageHeight?: number
  readonly stride: number
  readonly width: number
}
// Normative AV1 super-resolution filter from the AOMedia AV1 specification,
// indexed by the six-bit subpixel phase. Every row sums to 128.
const av1SuperresFilter = Int16Array.from([
  0, 0, 0, 128, 0, 0, 0, 0, 0, 0, -1, 128, 2, -1, 0, 0, 0, 1, -3, 127, 4, -2, 1, 0, 0, 1, -4, 127,
  6, -3, 1, 0, 0, 2, -6, 126, 8, -3, 1, 0, 0, 2, -7, 125, 11, -4, 1, 0, -1, 2, -8, 125, 13, -5, 2,
  0, -1, 3, -9, 124, 15, -6, 2, 0, -1, 3, -10, 123, 18, -6, 2, -1, -1, 3, -11, 122, 20, -7, 3, -1,
  -1, 4, -12, 121, 22, -8, 3, -1, -1, 4, -13, 120, 25, -9, 3, -1, -1, 4, -14, 118, 28, -9, 3, -1,
  -1, 4, -15, 117, 30, -10, 4, -1, -1, 5, -16, 116, 32, -11, 4, -1, -1, 5, -16, 114, 35, -12, 4, -1,
  -1, 5, -17, 112, 38, -12, 4, -1, -1, 5, -18, 111, 40, -13, 5, -1, -1, 5, -18, 109, 43, -14, 5, -1,
  -1, 6, -19, 107, 45, -14, 5, -1, -1, 6, -19, 105, 48, -15, 5, -1, -1, 6, -19, 103, 51, -16, 5, -1,
  -1, 6, -20, 101, 53, -16, 6, -1, -1, 6, -20, 99, 56, -17, 6, -1, -1, 6, -20, 97, 58, -17, 6, -1,
  -1, 6, -20, 95, 61, -18, 6, -1, -2, 7, -20, 93, 64, -18, 6, -2, -2, 7, -20, 91, 66, -19, 6, -1,
  -2, 7, -20, 88, 69, -19, 6, -1, -2, 7, -20, 86, 71, -19, 6, -1, -2, 7, -20, 84, 74, -20, 7, -2,
  -2, 7, -20, 81, 76, -20, 7, -1, -2, 7, -20, 79, 79, -20, 7, -2, -1, 7, -20, 76, 81, -20, 7, -2,
  -2, 7, -20, 74, 84, -20, 7, -2, -1, 6, -19, 71, 86, -20, 7, -2, -1, 6, -19, 69, 88, -20, 7, -2,
  -1, 6, -19, 66, 91, -20, 7, -2, -2, 6, -18, 64, 93, -20, 7, -2, -1, 6, -18, 61, 95, -20, 6, -1,
  -1, 6, -17, 58, 97, -20, 6, -1, -1, 6, -17, 56, 99, -20, 6, -1, -1, 6, -16, 53, 101, -20, 6, -1,
  -1, 5, -16, 51, 103, -19, 6, -1, -1, 5, -15, 48, 105, -19, 6, -1, -1, 5, -14, 45, 107, -19, 6, -1,
  -1, 5, -14, 43, 109, -18, 5, -1, -1, 5, -13, 40, 111, -18, 5, -1, -1, 4, -12, 38, 112, -17, 5, -1,
  -1, 4, -12, 35, 114, -16, 5, -1, -1, 4, -11, 32, 116, -16, 5, -1, -1, 4, -10, 30, 117, -15, 4, -1,
  -1, 3, -9, 28, 118, -14, 4, -1, -1, 3, -9, 25, 120, -13, 4, -1, -1, 3, -8, 22, 121, -12, 4, -1,
  -1, 3, -7, 20, 122, -11, 3, -1, -1, 2, -6, 18, 123, -10, 3, -1, 0, 2, -6, 15, 124, -9, 3, -1, 0,
  2, -5, 13, 125, -8, 2, -1, 0, 1, -4, 11, 125, -7, 2, 0, 0, 1, -3, 8, 126, -6, 2, 0, 0, 1, -3, 6,
  127, -4, 1, 0, 0, 1, -2, 4, 127, -3, 1, 0, 0, 0, -1, 2, 128, -1, 0, 0,
])

const allocateSampleBuffer = (source: Av1SampleArray, length: number): Av1SampleArray =>
  source instanceof Uint8Array ? new Uint8Array(length) : new Uint16Array(length)

const upscaleAv1Rows = (
  data: Av1SampleArray,
  sourceStride: number,
  sourceWidth: number,
  targetWidth: number,
  rows: number,
  sampleMaximum: number,
  sourceStartY = 0,
  sourceStorageRows = rows,
  reusableOutput?: Av1SampleArray,
): Av1SampleArray => {
  const outputLength = targetWidth * rows
  if (
    reusableOutput &&
    (reusableOutput.length < outputLength ||
      data instanceof Uint8Array !== reusableOutput instanceof Uint8Array)
  ) {
    throw invalidInput('AV1 super-resolution scratch plane is invalid')
  }
  const output =
    reusableOutput ??
    (data instanceof Uint8Array ? new Uint8Array(outputLength) : new Uint16Array(outputLength))
  const step = Math.floor((sourceWidth * 16_384 + Math.floor(targetWidth / 2)) / targetWidth)
  const error = targetWidth * step - sourceWidth * 16_384
  const initial =
    (Math.trunc(
      (-(targetWidth - sourceWidth) * 8_192 + Math.floor(targetWidth / 2)) / targetWidth,
    ) +
      128 -
      Math.trunc(error / 2)) &
    16_383
  const maximumSourceX = sourceStride - 1
  for (let y = 0; y < rows; y += 1) {
    let position = initial
    const sourceRow = ((sourceStartY + y) % sourceStorageRows) * sourceStride
    const targetRow = y * targetWidth
    for (let x = 0; x < targetWidth; x += 1) {
      const sourceStart = Math.floor(position / 16_384) - 4
      const filterOffset = ((position & 16_383) >> 8) * 8
      let sum = 0
      for (let tap = 0; tap < 8; tap += 1) {
        const sourceX = Math.max(0, Math.min(maximumSourceX, sourceStart + tap))
        sum += (data[sourceRow + sourceX] ?? 0) * (av1SuperresFilter[filterOffset + tap] ?? 0)
      }
      output[targetRow + x] = Math.max(0, Math.min(sampleMaximum, (sum + 64) >> 7))
      position += step
    }
  }
  return output.subarray(0, outputLength)
}

const upscaleAv1Plane = (
  plane: Plane,
  sourceWidth: number,
  targetWidth: number,
  height: number,
  sampleMaximum: number,
): Plane => ({
  data: upscaleAv1Rows(plane.data, plane.stride, sourceWidth, targetWidth, height, sampleMaximum),
  width: targetWidth,
  height,
  stride: targetWidth,
})

const upscaleAv1BoundaryPlane = (
  plane: Av1FilterPlane,
  sourceWidth: number,
  targetWidth: number,
  sampleMaximum: number,
): Av1FilterPlane => {
  if (!plane.rowOffsets) throw invalidInput('AV1 restoration boundary snapshot has no row map')
  const rows = plane.data.length / plane.stride
  if (!Number.isSafeInteger(rows)) {
    throw invalidInput('AV1 restoration boundary snapshot has an invalid stride')
  }
  return {
    data: upscaleAv1Rows(plane.data, plane.stride, sourceWidth, targetWidth, rows, sampleMaximum),
    width: targetWidth,
    height: plane.height,
    rowOffsets: plane.rowOffsets,
    stride: targetWidth,
  }
}

// Reconstruction rings contain complete rows, so wrapping the linear
// offset once is equivalent to wrapping the row and restoring its column.
const planeStorageOffset = (plane: Plane, offset: number): number =>
  plane.storageHeight === undefined ? offset - (plane.origin ?? 0) : offset % plane.data.length

const planeRead = (plane: Plane, logicalOffset: number, fallback: number): number => {
  if (
    logicalOffset < 0 ||
    (logicalOffset >= plane.stride * plane.height && plane.origin === undefined)
  )
    return fallback
  return plane.data[planeStorageOffset(plane, logicalOffset)] ?? fallback
}

const planeWrite = (plane: Plane, logicalOffset: number, value: number): void => {
  if (logicalOffset < 0 || logicalOffset >= plane.stride * plane.height) return
  plane.data[planeStorageOffset(plane, logicalOffset)] = value
}

interface PaletteColors {
  readonly colors: Uint16Array
  readonly size: number
}

interface PalettePlane extends PaletteColors {
  readonly indices: Uint8Array
}

interface MotionVectorCdfs {
  readonly bits: readonly Uint16Array[]
  readonly class: Uint16Array
  readonly class0: Uint16Array
  readonly sign: Uint16Array
}

type TransformDimension = 4 | 8 | 16 | 32 | 64
type CoefficientDimension = 4 | 8 | 16 | 32 | 64

const coefficientDimension = (value: number): CoefficientDimension | undefined =>
  value === 4 || value === 8 || value === 16 || value === 32 || value === 64 ? value : undefined

interface TransformShape {
  readonly height: TransformDimension
  readonly width: TransformDimension
}
const maximumTransformShape = (width: number, height: number): TransformShape => ({
  width: Math.min(width, 64) as TransformDimension,
  height: Math.min(height, 64) as TransformDimension,
})

const subTransformShape = (transform: TransformShape): TransformShape => {
  if (transform.width === transform.height) {
    const dimension = Math.max(4, transform.width >> 1) as TransformDimension
    return { width: dimension, height: dimension }
  }
  if (transform.width > transform.height * 2) {
    return { width: (transform.width >> 1) as TransformDimension, height: transform.height }
  }
  if (transform.height > transform.width * 2) {
    return { width: transform.width, height: (transform.height >> 1) as TransformDimension }
  }
  const dimension = Math.min(transform.width, transform.height) as TransformDimension
  return { width: dimension, height: dimension }
}

const adjustedChromaTransformShape = (width: number, height: number): TransformShape => {
  const transform = maximumTransformShape(width, height)
  if (transform.width === 64 && transform.height === 64) return { width: 32, height: 32 }
  if (transform.width === 64 && transform.height === 32) return { width: 32, height: 32 }
  if (transform.width === 32 && transform.height === 64) return { width: 32, height: 32 }
  if (transform.width === 64 && transform.height === 16) return { width: 32, height: 16 }
  if (transform.width === 16 && transform.height === 64) return { width: 16, height: 32 }
  return transform
}

interface IntraEdgeNode {
  readonly horizontal: readonly [number, number]
  readonly horizontal4: number
  readonly none: number
  readonly split: readonly IntraEdgeNode[]
  readonly tipSplit: readonly [number, number, number]
  readonly vertical: readonly [number, number]
  readonly vertical4: number
}

const EDGE_I444_TOP_RIGHT = 1
const EDGE_I422_TOP_RIGHT = 2
const EDGE_I420_TOP_RIGHT = 4
const EDGE_I444_BOTTOM_LEFT = 8
const EDGE_I422_BOTTOM_LEFT = 16
const EDGE_I420_BOTTOM_LEFT = 32
const EDGE_LUMA_TOP_RIGHT = EDGE_I444_TOP_RIGHT
const EDGE_LUMA_BOTTOM_LEFT = EDGE_I444_BOTTOM_LEFT
const EDGE_ALL_TOP_RIGHT = EDGE_I444_TOP_RIGHT | EDGE_I422_TOP_RIGHT | EDGE_I420_TOP_RIGHT
const EDGE_ALL_BOTTOM_LEFT = EDGE_I444_BOTTOM_LEFT | EDGE_I422_BOTTOM_LEFT | EDGE_I420_BOTTOM_LEFT

const createEdgeNode = (size: number, flags: number): IntraEdgeNode => {
  const tipSplit: readonly [number, number, number] =
    size === 8
      ? [
          (flags & EDGE_ALL_TOP_RIGHT) | EDGE_I422_BOTTOM_LEFT,
          flags | EDGE_I444_TOP_RIGHT,
          flags & (EDGE_I420_TOP_RIGHT | EDGE_I422_BOTTOM_LEFT | EDGE_I420_BOTTOM_LEFT),
        ]
      : [0, 0, 0]
  return {
    none: flags,
    horizontal: [
      flags | EDGE_ALL_BOTTOM_LEFT,
      size === 8
        ? flags & (EDGE_ALL_BOTTOM_LEFT | EDGE_I420_TOP_RIGHT)
        : flags & EDGE_ALL_BOTTOM_LEFT,
    ],
    vertical: [
      flags | EDGE_ALL_TOP_RIGHT,
      size === 8
        ? flags & (EDGE_ALL_TOP_RIGHT | EDGE_I422_BOTTOM_LEFT | EDGE_I420_BOTTOM_LEFT)
        : flags & EDGE_ALL_TOP_RIGHT,
    ],
    horizontal4: EDGE_ALL_BOTTOM_LEFT | (size === 16 ? flags & EDGE_I420_TOP_RIGHT : 0),
    vertical4:
      EDGE_ALL_TOP_RIGHT |
      (size === 16 ? flags & (EDGE_I422_BOTTOM_LEFT | EDGE_I420_BOTTOM_LEFT) : 0),
    tipSplit,
    split: [],
  }
}

const createModeNode = (
  size: number,
  topRightAvailable: boolean,
  bottomLeftAvailable: boolean,
): IntraEdgeNode => {
  const flags =
    (topRightAvailable ? EDGE_ALL_TOP_RIGHT : 0) | (bottomLeftAvailable ? EDGE_ALL_BOTTOM_LEFT : 0)
  const base = createEdgeNode(size, flags)
  if (size <= 8) return base
  const childSize = size >> 1
  const split: IntraEdgeNode[] = []
  for (let index = 0; index < 4; index += 1) {
    const childTopRight = !(index === 3 || (index === 1 && !topRightAvailable))
    const childBottomLeft = index === 0 || (index === 2 && bottomLeftAvailable)
    split.push(
      childSize === 8
        ? createEdgeNode(
            childSize,
            (childTopRight ? EDGE_ALL_TOP_RIGHT : 0) | (childBottomLeft ? EDGE_ALL_BOTTOM_LEFT : 0),
          )
        : createModeNode(childSize, childTopRight, childBottomLeft),
    )
  }
  return { ...base, split }
}

const intraEdgeRoots = new Map([
  [64, createModeNode(64, true, false)],
  [128, createModeNode(128, true, false)],
])

interface RestorationReference {
  readonly horizontal: Int32Array
  readonly sgr: Int32Array
  readonly vertical: Int32Array
}

const createRestorationReference = (): RestorationReference => ({
  horizontal: Int32Array.from([3, -7, 15]),
  sgr: Int32Array.from([-32, 31]),
  vertical: Int32Array.from([3, -7, 15]),
})

const countRestorationUnits = (unitSize: number, frameSize: number): number =>
  Math.max(Math.floor((frameSize + (unitSize >> 1)) / unitSize), 1)

const restorationLayout = (
  frame: Av1Frame,
  plane: number,
  chromaShiftX: number,
  chromaShiftY: number,
  storageLumaRows?: number,
) => {
  const shiftX = plane === 0 ? 0 : chromaShiftX
  const shiftY = plane === 0 ? 0 : chromaShiftY
  const unitSize = frame.header.restorationUnitSizes[plane] ?? 256
  if (
    !Number.isSafeInteger(unitSize) ||
    unitSize < 32 ||
    unitSize > 256 ||
    (unitSize & (unitSize - 1)) !== 0
  ) {
    throw invalidInput('AV1 restoration unit size is invalid')
  }
  const rows = countRestorationUnits(unitSize, Math.ceil(frame.header.frameHeight / 2 ** shiftY))
  const columns = countRestorationUnits(
    unitSize,
    Math.ceil(frame.header.upscaledWidth / 2 ** shiftX),
  )
  const storedRows =
    storageLumaRows === undefined
      ? rows
      : Math.min(rows, Math.ceil((storageLumaRows >> shiftY) / unitSize) + 2)
  const units = storedRows * columns
  if (!Number.isSafeInteger(units)) {
    throw invalidInput('AV1 restoration unit grid is invalid')
  }
  return { unitSize, rows, columns, units }
}

const createRestorationPlaneState = (
  frame: Av1Frame,
  plane: number,
  chromaShiftX: number,
  chromaShiftY: number,
  storageLumaRows?: number,
): Av1RestorationPlaneState => {
  const { unitSize, rows, columns, units } = restorationLayout(
    frame,
    plane,
    chromaShiftX,
    chromaShiftY,
    storageLumaRows,
  )
  return {
    unitSize,
    rows,
    columns,
    types: new Uint8Array(units),
    wiener: new Int8Array(units * 6),
    sgrSets: new Uint8Array(units),
    sgrXqd: new Int16Array(units * 2),
  }
}

const inverseRecenter = (reference: number, value: number): number => {
  if (value > 2 * reference) return value
  return (value & 1) === 1 ? reference - ((value + 1) >> 1) : reference + (value >> 1)
}

// Conservative allowance for retained CDF buffers and their typed array views.
export const av1AnimationContextBytes = 512 * 1024

export interface Av1AnimationReference {
  readonly header: Av1FrameHeader
  readonly decoded: Av1DecodedFrame
  readonly context: Av1AnimationContext
  readonly motion: Av1MotionField | undefined
}

interface AnimationState {
  readonly motion: Av1MotionField | undefined
  readonly references: readonly (Av1AnimationReference | undefined)[]
  context: Av1AnimationContext | undefined
}

export class RestrictedIntraTileDecoder {
  #inter: Av1InterModes | undefined
  #references: AnimationState['references'] | undefined

  readonly #sequence: Av1SequenceHeader
  readonly #frame: Av1Frame
  readonly #symbols: Av1SymbolDecoder
  readonly #coefficientScratch = new Int32Array(64 * 32)
  readonly #coefficients: Av1CoefficientDecoder
  readonly #miColumns: number
  readonly #miRows: number
  readonly #tile: Av1Tile
  readonly #chromaMiColumns: number
  readonly #contextMiColumnStart: number
  readonly #contextMiColumns: number
  readonly #contextMiRowStart: number
  readonly #chromaContextMiColumnStart: number
  readonly #chromaContextMiColumns: number
  readonly #chromaContextMiRowStart: number
  readonly #contextMiRows: number
  readonly #chromaContextMiRows: number
  readonly #planeContextRows: readonly [number, number, number]
  readonly #planeContextColumnStarts: readonly [number, number, number]
  readonly #planeContextColumns: readonly [number, number, number]
  readonly #planeContextRowStarts: readonly [number, number, number]
  readonly #chromaShiftX: number
  readonly #chromaShiftY: number
  readonly #chromaTopRightEdge: number
  readonly #chromaBottomLeftEdge: number
  readonly #leftPredictionBase = new Int16Array(64)
  readonly #leftPredictionWeight = new Uint8Array(64)
  // Directional predictions can extend to width + height. Only edges of
  // length 16 or less can be doubled, with one extra sample for the corner.
  readonly #above = new Uint16Array(128)
  readonly #left = new Uint16Array(128)
  readonly #expandedAbove = new Uint16Array(33)
  readonly #expandedLeft = new Uint16Array(33)
  readonly #cflSamples = new Uint16Array(32 * 32)
  #cflEdge: Plane | undefined
  #cflEdgeData: Uint16Array | undefined
  readonly #sampleMaximum: number
  readonly #sampleMidpoint: number
  readonly #blockWidths: Uint8Array
  readonly #blockHeights: Uint8Array
  readonly #skips: Uint8Array
  readonly #segmentIds: Uint8Array
  readonly #yModes: Uint8Array
  readonly #uvModes: Uint8Array
  readonly #intraFlags: Uint8Array
  readonly #motionX: Int32Array
  readonly #motionY: Int32Array
  readonly #motionCandidateX = new Int32Array(8)
  readonly #motionCandidateY = new Int32Array(8)
  readonly #motionCandidateWeights = new Uint16Array(8)
  #motionCandidateCount = 0
  readonly #paletteSizes: readonly [Uint8Array, Uint8Array]
  readonly #paletteColors: readonly [Uint16Array, Uint16Array]
  readonly #transformWidths: readonly [Uint8Array, Uint8Array, Uint8Array]
  readonly #transformHeights: readonly [Uint8Array, Uint8Array, Uint8Array]
  readonly #transformTypes: Uint8Array
  readonly #cdefColumns: number
  readonly #cdefColumnStart: number
  readonly #cdefRowStart: number
  readonly #cdefIndices: Uint16Array
  readonly #clampedPlanes: readonly (Uint8ClampedArray | undefined)[]
  readonly #filterReplay: boolean
  readonly #superblockMi: number
  readonly #planes: readonly [Plane, Plane, Plane]
  readonly #levelContexts: readonly [Uint8Array, Uint8Array, Uint8Array]
  readonly #dcContexts: readonly [Uint8Array, Uint8Array, Uint8Array]
  readonly #reconstructedContexts: readonly [Uint8Array, Uint8Array, Uint8Array]
  readonly #partitionCdfs: (Uint16Array | undefined)[] = []
  readonly #skipCdfs = skipDefaults.map(cdf)
  readonly #segmentIdCdfs: readonly Uint16Array[]
  readonly #yModeCdfs: (Uint16Array | undefined)[] = []
  readonly #uvModeCdfs: (Uint16Array | undefined)[] = []
  readonly #paletteYModeCdfs = paletteYModeDefaults.map((contexts) => contexts.map(cdf))
  readonly #paletteUvModeCdfs = paletteUvModeDefaults.map(cdf)
  readonly #paletteSizeCdfs = paletteSizeDefaults.map((plane) => plane.map(cdf))
  readonly #colorMapCdfs = colorMapDefaults.map((plane) => plane.map((sizes) => sizes.map(cdf)))
  readonly #angleDeltaCdfs = angleDeltaDefaults.map(cdf)
  readonly #transformDepthCdfs: (Uint16Array | undefined)[] = []
  readonly #transformPartitionCdfs = transformPartitionDefaults.map((probability) =>
    cdf([probability, 32768, 0]),
  )
  readonly #interTransformTypeCdfs = interTransformTypeDefaults.map((set) => set.map(cdf))
  readonly #cflSignCdf = cdf(cflSignDefault)
  readonly #cflAlphaCdfs = cflAlphaDefaults.map(cdf)
  readonly #filterCdfs = new Map<number, Uint16Array>()
  readonly #filterModeCdf = cdf(filterIntraModeDefault)
  readonly #intrabcCdf = cdf(intrabcDefault)
  readonly #motionVectorJointCdf = cdf(motionVectorJointDefault)
  readonly #motionVectorCdfs: readonly [MotionVectorCdfs, MotionVectorCdfs] = [
    {
      bits: motionVectorBitDefaults.map((probability) => cdf([probability, 32768, 0])),
      class: cdf(motionVectorClassDefault),
      class0: cdf([27648, 32768, 0]),
      sign: cdf([16384, 32768, 0]),
    },
    {
      bits: motionVectorBitDefaults.map((probability) => cdf([probability, 32768, 0])),
      class: cdf(motionVectorClassDefault),
      class0: cdf([27648, 32768, 0]),
      sign: cdf([16384, 32768, 0]),
    },
  ]
  readonly #deltaQCdf = cdf([28160, 32120, 32677, 32768, 0])
  readonly #restorationWienerCdf = cdf([11570, 32768, 0])
  readonly #restorationSgrCdf = cdf([16855, 32768, 0])
  readonly #restorationSwitchableCdf = cdf([9413, 22581, 32768, 0])
  readonly #restorationReferences: readonly RestorationReference[] = [
    createRestorationReference(),
    createRestorationReference(),
    createRestorationReference(),
  ]
  readonly #restoration: readonly [
    Av1RestorationPlaneState,
    Av1RestorationPlaneState,
    Av1RestorationPlaneState,
  ]
  readonly #intraTxTypeCdfs: (Uint16Array | undefined)[] = []
  readonly #allZero4x4Cdfs: readonly Uint16Array[]
  readonly #allZero8x8Cdfs: readonly Uint16Array[]
  readonly #allZero16x16Cdfs: readonly Uint16Array[]
  readonly #allZero32x32Cdfs: readonly Uint16Array[]
  readonly #allZero64x64Cdfs: readonly Uint16Array[]
  #currentQuantizer: number
  readonly #segmentQuantizerDeltas: Int16Array
  #blockQuantizer: number
  constructor(
    sequence: Av1SequenceHeader,
    frame: Av1Frame,
    planes: readonly [Plane, Plane, Plane],
    tileIndex = 0,
    filterReplay = false,
    sharedRestoration?: Av1PostFilterState['restoration'],
  ) {
    this.#filterReplay = filterReplay
    this.#superblockMi = sequence.use128x128Superblock ? 32 : 16
    const tile = frame.tiles[tileIndex]
    if (!tile) throw invalidInput('AV1 tile payload is missing')
    this.#tile = tile
    this.#sequence = sequence
    this.#frame = frame
    this.#currentQuantizer = frame.header.baseQuantizer
    this.#blockQuantizer = frame.header.baseQuantizer
    this.#symbols = new Av1SymbolDecoder(tile.data, !frame.header.disableCdfUpdate)
    this.#miColumns = 2 * ((frame.header.frameWidth + 7) >> 3)
    this.#miRows = 2 * ((frame.header.frameHeight + 7) >> 3)
    this.#chromaShiftX = sequence.chromaSubsampling === '444' ? 0 : 1
    this.#chromaShiftY = sequence.chromaSubsampling === '420' ? 1 : 0
    this.#chromaTopRightEdge = 1 << (this.#chromaShiftX + this.#chromaShiftY)
    this.#chromaBottomLeftEdge = this.#chromaTopRightEdge << 3
    this.#sampleMaximum = 2 ** sequence.bitDepth - 1
    this.#sampleMidpoint = 1 << (sequence.bitDepth - 1)
    this.#chromaMiColumns = sequence.monochrome ? 0 : this.#miColumns >> this.#chromaShiftX
    this.#contextMiColumnStart = tile.miColumnStart
    this.#contextMiColumns = tile.miColumnEnd - tile.miColumnStart
    this.#contextMiRowStart = tile.miRowStart
    this.#chromaContextMiColumnStart = sequence.monochrome
      ? 0
      : tile.miColumnStart >> this.#chromaShiftX
    this.#chromaContextMiColumns = sequence.monochrome
      ? 0
      : (tile.miColumnEnd >> this.#chromaShiftX) - this.#chromaContextMiColumnStart
    this.#chromaContextMiRowStart = sequence.monochrome ? 0 : tile.miRowStart >> this.#chromaShiftY
    // Prediction and entropy need the current and previous superblock rows.
    // Filter replay shares these maps with a larger, four-row pixel window.
    this.#contextMiRows = Math.min(
      tile.miRowEnd - tile.miRowStart,
      filterReplay ? (planes[0].storageHeight ?? planes[0].height) >> 2 : 2 * this.#superblockMi,
    )
    this.#chromaContextMiRows = sequence.monochrome ? 0 : this.#contextMiRows >> this.#chromaShiftY
    this.#planeContextRows = [
      this.#contextMiRows,
      this.#chromaContextMiRows,
      this.#chromaContextMiRows,
    ]
    this.#planeContextColumnStarts = [
      this.#contextMiColumnStart,
      this.#chromaContextMiColumnStart,
      this.#chromaContextMiColumnStart,
    ]
    this.#planeContextColumns = [
      this.#contextMiColumns,
      this.#chromaContextMiColumns,
      this.#chromaContextMiColumns,
    ]
    this.#planeContextRowStarts = [
      this.#contextMiRowStart,
      this.#chromaContextMiRowStart,
      this.#chromaContextMiRowStart,
    ]
    const lumaContextLength = this.#contextMiColumns * this.#contextMiRows
    const chromaContextLength = this.#chromaContextMiColumns * this.#chromaContextMiRows
    this.#blockWidths = new Uint8Array(lumaContextLength)
    this.#blockHeights = new Uint8Array(lumaContextLength)
    this.#skips = new Uint8Array(lumaContextLength)
    this.#segmentIds = new Uint8Array(frame.header.segmentation.enabled ? lumaContextLength : 0)
    this.#segmentIdCdfs = frame.header.segmentation.enabled ? segmentIdDefaults.map(cdf) : []
    this.#segmentQuantizerDeltas = new Int16Array(8)
    if (frame.header.segmentation.enabled) {
      for (let segment = 0; segment < this.#segmentQuantizerDeltas.length; segment += 1) {
        this.#segmentQuantizerDeltas[segment] =
          frame.header.segmentation.featureEnabled[segment]?.[0] === true
            ? (frame.header.segmentation.featureData[segment]?.[0] ?? 0)
            : 0
      }
    }
    this.#yModes = new Uint8Array(lumaContextLength)
    this.#uvModes = new Uint8Array(chromaContextLength)
    this.#intraFlags = new Uint8Array(lumaContextLength)
    this.#motionX = new Int32Array(frame.header.allowIntrabc ? lumaContextLength : 0)
    this.#motionY = new Int32Array(frame.header.allowIntrabc ? lumaContextLength : 0)
    // Only the immediately adjacent block above or left contributes a palette.
    // Cache one top entry per column and one left entry per superblock row.
    const paletteContextLength = frame.header.allowScreenContentTools
      ? this.#contextMiColumns + this.#superblockMi
      : 0
    this.#paletteSizes = [
      new Uint8Array(paletteContextLength),
      new Uint8Array(paletteContextLength),
    ]
    this.#paletteColors = [
      new Uint16Array(paletteContextLength * 8),
      new Uint16Array(paletteContextLength * 8),
    ]
    const transformContextLength = (planeIndex: number): number =>
      (this.#planeContextColumns[planeIndex] ?? 0) * (this.#planeContextRows[planeIndex] ?? 0)
    this.#transformWidths = [
      new Uint8Array(transformContextLength(0)),
      new Uint8Array(transformContextLength(1)),
      new Uint8Array(transformContextLength(2)),
    ]
    this.#transformHeights = [
      new Uint8Array(transformContextLength(0)),
      new Uint8Array(transformContextLength(1)),
      new Uint8Array(transformContextLength(2)),
    ]
    this.#transformTypes = new Uint8Array(
      frame.header.allowIntrabc || frame.header.inter ? lumaContextLength : 0,
    )
    this.#cdefColumnStart = tile.miColumnStart >> 4
    this.#cdefRowStart = tile.miRowStart >> 4
    this.#cdefColumns = Math.ceil(tile.miColumnEnd / 16) - this.#cdefColumnStart
    const cdefRows = Math.ceil(tile.miRowEnd / 16) - this.#cdefRowStart
    this.#cdefIndices = new Uint16Array(
      this.#cdefColumns * Math.min(cdefRows, Math.ceil(this.#contextMiRows / 16)),
    )
    this.#planes = planes
    // A complete transform cannot straddle the wrap point in a ring
    // aligned to superblock rows. Other rings still clip row by row.
    this.#clampedPlanes = planes.map(({ data, storageHeight }, plane) => {
      const rows = (4 * this.#superblockMi) >> (plane ? this.#chromaShiftY : 0)
      return (storageHeight === undefined || storageHeight % rows === 0) &&
        data instanceof Uint8Array
        ? new Uint8ClampedArray(data.buffer, data.byteOffset, data.length)
        : undefined
    })
    this.#restoration = sharedRestoration ?? [
      createRestorationPlaneState(
        frame,
        0,
        this.#chromaShiftX,
        this.#chromaShiftY,
        this.#contextMiRows * 4,
      ),
      createRestorationPlaneState(
        frame,
        1,
        this.#chromaShiftX,
        this.#chromaShiftY,
        this.#contextMiRows * 4,
      ),
      createRestorationPlaneState(
        frame,
        2,
        this.#chromaShiftX,
        this.#chromaShiftY,
        this.#contextMiRows * 4,
      ),
    ]
    this.#levelContexts = [
      new Uint8Array(transformContextLength(0)),
      new Uint8Array(transformContextLength(1)),
      new Uint8Array(transformContextLength(2)),
    ]
    this.#dcContexts = [
      new Uint8Array(transformContextLength(0)),
      new Uint8Array(transformContextLength(1)),
      new Uint8Array(transformContextLength(2)),
    ]
    this.#reconstructedContexts = [
      new Uint8Array(transformContextLength(0)),
      new Uint8Array(transformContextLength(1)),
      new Uint8Array(transformContextLength(2)),
    ]
    const qContext =
      frame.header.baseQuantizer <= 20
        ? 0
        : frame.header.baseQuantizer <= 60
          ? 1
          : frame.header.baseQuantizer <= 120
            ? 2
            : 3
    const defaults = allZeroDefaults[qContext]
    const defaults8x8 = allZero8x8Defaults[qContext]
    const defaults16x16 = allZero16x16Defaults[qContext]
    const defaults32x32 = allZero32x32Defaults[qContext]
    const defaults64x64 = allZero64x64Defaults[qContext]
    if (!defaults || !defaults8x8 || !defaults16x16 || !defaults32x32 || !defaults64x64)
      throw invalidInput('AV1 coefficient quantizer context is invalid')
    this.#allZero4x4Cdfs = defaults.map((probability) => cdf([probability, 32768, 0]))
    this.#allZero8x8Cdfs = defaults8x8.map((probability) => cdf([probability, 32768, 0]))
    this.#allZero16x16Cdfs = defaults16x16.map((probability) => cdf([probability, 32768, 0]))
    this.#allZero32x32Cdfs = defaults32x32.map((probability) => cdf([probability, 32768, 0]))
    this.#allZero64x64Cdfs = defaults64x64.map((probability) => cdf([probability, 32768, 0]))
    this.#coefficients = new Av1CoefficientDecoder(this.#symbols, qContext)
  }

  loadAnimationState(state: AnimationState): void {
    const header = this.#frame.header
    const inter = header.inter
    const modes = new Av1InterModes(state.motion)
    if (inter) {
      this.#inter = modes
      this.#references = state.references
    }
    const context: Av1AnimationContext = {
      dense: [
        ...modes.tables(),
        ...this.#paletteYModeCdfs.flat(),
        ...this.#paletteUvModeCdfs,
        ...this.#paletteSizeCdfs.flat(),
        ...this.#colorMapCdfs.flat(2),
        ...this.#skipCdfs,
        ...this.#angleDeltaCdfs,
        ...this.#transformPartitionCdfs,
        ...this.#interTransformTypeCdfs.flat(),
        this.#cflSignCdf,
        ...this.#cflAlphaCdfs,
        this.#filterModeCdf,
        this.#deltaQCdf,
        this.#restorationWienerCdf,
        this.#restorationSgrCdf,
        this.#restorationSwitchableCdf,
        ...this.#allZero4x4Cdfs,
        ...this.#allZero8x8Cdfs,
        ...this.#allZero16x16Cdfs,
        ...this.#allZero32x32Cdfs,
        ...this.#allZero64x64Cdfs,
        ...this.#coefficients.animationCdfs(),
      ],
      sparse: [
        this.#partitionCdfs,
        this.#uvModeCdfs,
        this.#transformDepthCdfs,
        this.#intraTxTypeCdfs,
      ],
      filters: this.#filterCdfs,
    }
    const source = state.context
    if (source) loadAnimationCdfs(source, context)
    if (!header.disableFrameEndUpdateCdf || header.disableCdfUpdate) state.context = context
    else if (!source)
      throw unsupportedOperation('AV1 animation requires a saved frame entropy context')
  }

  #lumaContextIndex(row: number, column: number): number {
    return (
      ((row - this.#contextMiRowStart) % this.#contextMiRows) * this.#contextMiColumns +
      column -
      this.#contextMiColumnStart
    )
  }

  #chromaContextIndex(row: number, column: number): number {
    return (
      ((row - this.#chromaContextMiRowStart) % this.#chromaContextMiRows) *
        this.#chromaContextMiColumns +
      column -
      this.#chromaContextMiColumnStart
    )
  }

  #planeContextIndex(planeIndex: number, row: number, column: number): number {
    const rows = this.#planeContextRows[planeIndex]
    const columns = this.#planeContextColumns[planeIndex]
    const rowStart = this.#planeContextRowStarts[planeIndex]
    const columnStart = this.#planeContextColumnStarts[planeIndex]
    if (
      rows === undefined ||
      rows === 0 ||
      columns === undefined ||
      rowStart === undefined ||
      columnStart === undefined
    ) {
      return 0
    }
    return ((row - rowStart) % rows) * columns + column - columnStart
  }

  #clearContextRows(row: number, rows: number): void {
    // At wraparound, a complete superblock row occupies one contiguous
    // section of each map. The initial pass starts with zeroed storage.
    if (row - this.#contextMiRowStart < this.#contextMiRows) return
    const cdefStart =
      (((row >> 4) - this.#cdefRowStart) * this.#cdefColumns) % this.#cdefIndices.length
    this.#cdefIndices.fill(0, cdefStart, cdefStart + Math.ceil(rows / 16) * this.#cdefColumns)
    const start = this.#lumaContextIndex(row, this.#contextMiColumnStart)
    const end = start + rows * this.#contextMiColumns
    this.#blockWidths.fill(0, start, end)
    this.#blockHeights.fill(0, start, end)
    this.#skips.fill(0, start, end)
    this.#yModes.fill(0, start, end)
    this.#intraFlags.fill(0, start, end)
    this.#segmentIds.fill(0, start, end)
    this.#motionX.fill(0, start, end)
    this.#motionY.fill(0, start, end)
    this.#transformTypes.fill(0, start, end)
    this.#clearPlaneContexts(0, start, end)
    if (this.#chromaContextMiRows > 0) {
      const chromaStart = this.#chromaContextIndex(
        row >> this.#chromaShiftY,
        this.#chromaContextMiColumnStart,
      )
      const chromaEnd = chromaStart + (rows >> this.#chromaShiftY) * this.#chromaContextMiColumns
      this.#uvModes.fill(0, chromaStart, chromaEnd)
      this.#clearPlaneContexts(1, chromaStart, chromaEnd)
      this.#clearPlaneContexts(2, chromaStart, chromaEnd)
    }
  }

  #clearPlaneContexts(plane: 0 | 1 | 2, start: number, end: number): void {
    this.#transformWidths[plane].fill(0, start, end)
    this.#transformHeights[plane].fill(0, start, end)
    this.#levelContexts[plane].fill(0, start, end)
    this.#dcContexts[plane].fill(0, start, end)
    this.#reconstructedContexts[plane].fill(0, start, end)
  }

  finishTile(): void {
    this.#symbols.finish()
  }

  // Multi-tile replay advances each column by exactly one row, with no lookahead.
  decodeSuperblockRow(row: number, superblockPixels: number): void {
    const superblockMi = superblockPixels >> 2
    this.#clearContextRows(row, superblockMi)
    for (
      let column = this.#tile.miColumnStart;
      column < this.#tile.miColumnEnd;
      column += superblockMi
    ) {
      const edgeRoot = intraEdgeRoots.get(superblockPixels)
      if (!edgeRoot) throw invalidInput('AV1 intra edge root is missing')
      this.#readRestorationForSuperblock(row, column)
      this.#decodePartition(row, column, superblockPixels, edgeRoot)
    }
  }

  *decodeRows(): Generator<{ readonly height: number; readonly y: number }> {
    const superblockPixels = this.#sequence.use128x128Superblock ? 128 : 64
    const superblockMi = superblockPixels >> 2
    let previousY: number | undefined
    for (let row = this.#tile.miRowStart; row < this.#tile.miRowEnd; row += superblockMi) {
      this.decodeSuperblockRow(row, superblockPixels)
      if (previousY !== undefined) {
        yield {
          y: previousY,
          height: Math.min(superblockPixels, this.#frame.header.frameHeight - previousY),
        }
      }
      previousY = row * 4
    }
    this.#symbols.finish()
    if (previousY !== undefined) {
      yield {
        y: previousY,
        height: Math.min(superblockPixels, this.#frame.header.frameHeight - previousY),
      }
    }
  }

  postFilterState(): Av1PostFilterState {
    return {
      bitDepth: this.#sequence.bitDepth,
      contextMiColumns: this.#contextMiColumns,
      contextMiRows: this.#contextMiRows,
      miColumns: this.#miColumns,
      miColumnStart: this.#contextMiColumnStart,
      miRows: this.#miRows,
      miRowStart: this.#contextMiRowStart,
      chromaShiftX: this.#chromaShiftX,
      chromaShiftY: this.#chromaShiftY,
      skips: this.#skips,
      segmentIds: this.#segmentIds,
      transformWidths: this.#transformWidths,
      transformHeights: this.#transformHeights,
      cdefColumns: this.#cdefColumns,
      cdefIndices: this.#cdefIndices,
      restoration: this.#restoration,
    }
  }

  #readRestorationForSuperblock(row: number, column: number): void {
    if (this.#frame.header.restorationTypes.every((type) => type === 0)) return
    for (let plane = 0; plane < 3; plane += 1) {
      const frameType = this.#frame.header.restorationTypes[plane] ?? 0
      if (frameType === 0) continue
      const subsamplingX = plane === 0 ? 0 : this.#chromaShiftX
      const subsamplingY = plane === 0 ? 0 : this.#chromaShiftY
      const unitSize = this.#frame.header.restorationUnitSizes[plane]
      if (unitSize === undefined || unitSize < 32 || (unitSize & (unitSize - 1)) !== 0) {
        throw invalidInput('AV1 restoration unit size is invalid')
      }
      const planeState = this.#restoration[plane]
      if (!planeState) throw invalidInput('AV1 restoration plane state is invalid')
      const superblockMi = this.#sequence.use128x128Superblock ? 32 : 16
      const rowNumerator = 4 >> subsamplingY
      const columnNumerator = 4 >> subsamplingX
      const usesSuperres = this.#frame.header.frameWidth !== this.#frame.header.upscaledWidth
      const unitColumnNumerator =
        columnNumerator * (usesSuperres ? this.#frame.header.superresDenominator : 1)
      const unitColumnDenominator = unitSize * (usesSuperres ? 8 : 1)
      const unitRowStart = Math.floor((row * rowNumerator + unitSize - 1) / unitSize)
      const unitRowEnd = Math.min(
        planeState.rows,
        Math.floor(((row + superblockMi) * rowNumerator + unitSize - 1) / unitSize),
      )
      const unitColumnStart = Math.floor(
        (column * unitColumnNumerator + unitColumnDenominator - 1) / unitColumnDenominator,
      )
      const unitColumnEnd = Math.min(
        planeState.columns,
        Math.floor(
          ((column + superblockMi) * unitColumnNumerator + unitColumnDenominator - 1) /
            unitColumnDenominator,
        ),
      )
      for (let unitRow = unitRowStart; unitRow < unitRowEnd; unitRow += 1) {
        for (let unitColumn = unitColumnStart; unitColumn < unitColumnEnd; unitColumn += 1) {
          this.#readRestorationUnit(plane, frameType, unitRow, unitColumn)
        }
      }
    }
  }

  #readRestorationUnit(
    plane: number,
    frameType: number,
    unitRow: number,
    unitColumn: number,
  ): void {
    let type: number
    if (frameType === 3) type = this.#symbols.readSymbol(this.#restorationSwitchableCdf)
    else {
      const enabled = this.#symbols.readSymbol(
        frameType === 1 ? this.#restorationWienerCdf : this.#restorationSgrCdf,
      )
      type = enabled === 1 ? frameType : 0
    }
    const reference = this.#restorationReferences[plane]
    const planeState = this.#restoration[plane]
    if (!reference || !planeState) throw invalidInput('AV1 restoration plane is invalid')
    let unitIndex = unitRow * planeState.columns + unitColumn
    if (this.#filterReplay) unitIndex %= planeState.types.length
    if (unitIndex < 0 || unitIndex >= planeState.types.length) {
      throw invalidInput('AV1 restoration unit index is invalid')
    }
    planeState.types[unitIndex] = type
    if (type === 1) {
      let pass = 0
      for (const target of [reference.vertical, reference.horizontal]) {
        if (plane === 0) target[0] = this.#readRestorationSubexp((target[0] ?? 0) + 5, 16, 1) - 5
        else target[0] = 0
        target[1] = this.#readRestorationSubexp((target[1] ?? 0) + 23, 32, 2) - 23
        target[2] = this.#readRestorationSubexp((target[2] ?? 0) + 17, 64, 3) - 17
        const targetOffset = unitIndex * 6 + pass * 3
        planeState.wiener.set(target, targetOffset)
        pass += 1
      }
    } else if (type === 2) {
      const set = this.#symbols.readLiteral(4)
      const firstRadius = set < 10 || set >= 14
      const secondRadius = set < 14
      reference.sgr[0] = firstRadius
        ? this.#readRestorationSubexp((reference.sgr[0] ?? 0) + 96, 128, 4) - 96
        : 0
      reference.sgr[1] = secondRadius
        ? this.#readRestorationSubexp((reference.sgr[1] ?? 0) + 32, 128, 4) - 32
        : Math.max(-32, Math.min(95, 128 - (reference.sgr[0] ?? 0)))
      planeState.sgrSets[unitIndex] = set
      planeState.sgrXqd[unitIndex * 2] = reference.sgr[0] ?? 0
      planeState.sgrXqd[unitIndex * 2 + 1] = reference.sgr[1] ?? 0
    }
  }

  #readRestorationSubexp(reference: number, maximum: number, bits: number): number {
    let offset = 0
    let width = bits
    if (this.#symbols.readBoolean() === 1) {
      if (this.#symbols.readBoolean() === 1) width += this.#symbols.readBoolean() + 1
      offset = 1 << width
    }
    const value = this.#symbols.readLiteral(width) + offset
    return reference * 2 <= maximum
      ? inverseRecenter(reference, value)
      : maximum - 1 - inverseRecenter(maximum - 1 - reference, value)
  }

  #decodePartition(row: number, column: number, size: number, edges: IntraEdgeNode): void {
    if (row >= this.#miRows || column >= this.#miColumns) return
    const blockMi = size >> 2
    const halfMi = blockMi >> 1
    const hasRows = row + halfMi < this.#miRows
    const hasColumns = column + halfMi < this.#miColumns
    let partition = 0
    if (size >= 8) {
      const above =
        row > this.#tile.miRowStart &&
        (this.#blockWidths[this.#lumaContextIndex(row - 1, column)] ?? 0) < size
      const left =
        column > this.#tile.miColumnStart &&
        (this.#blockHeights[this.#lumaContextIndex(row, column - 1)] ?? 0) < size
      const context = Number(left) * 2 + Number(above)
      const key = size + context
      let partitionCdf = this.#partitionCdfs[key]
      if (!partitionCdf) {
        const defaults = partitionDefaults.get(size)?.[context]
        if (!defaults) throw unsupportedOperation(`Unsupported AV1 partition size ${size}`)
        partitionCdf = cdf(defaults)
        this.#partitionCdfs[key] = partitionCdf
      }
      if (hasRows && hasColumns) {
        partition = this.#symbols.readSymbol(partitionCdf)
      } else if (hasColumns) {
        partition = this.#symbols.readSymbol(edgePartitionCdf(partitionCdf, size, 'horizontal'))
          ? 3
          : 1
      } else if (hasRows) {
        partition = this.#symbols.readSymbol(edgePartitionCdf(partitionCdf, size, 'vertical'))
          ? 3
          : 2
      } else {
        partition = 3
      }
    }

    if (partition === 0 || size === 4) {
      this.#decodeBlock(row, column, size, size, edges.none)
      return
    }
    const half = size >> 1
    if (partition === 1) {
      this.#decodeBlock(row, column, size, half, edges.horizontal[0])
      if (hasRows) this.#decodeBlock(row + halfMi, column, size, half, edges.horizontal[1])
    } else if (partition === 2) {
      this.#decodeBlock(row, column, half, size, edges.vertical[0])
      if (hasColumns) this.#decodeBlock(row, column + halfMi, half, size, edges.vertical[1])
    } else if (partition === 3) {
      if (size === 8) {
        this.#decodeBlock(row, column, 4, 4, 63)
        this.#decodeBlock(row, column + 1, 4, 4, edges.tipSplit[0])
        this.#decodeBlock(row + 1, column, 4, 4, edges.tipSplit[1])
        this.#decodeBlock(row + 1, column + 1, 4, 4, edges.tipSplit[2])
      } else {
        const [topLeft, topRight, bottomLeft, bottomRight] = edges.split
        if (!topLeft || !topRight || !bottomLeft || !bottomRight) {
          throw invalidInput('AV1 intra edge split node is missing')
        }
        this.#decodePartition(row, column, half, topLeft)
        this.#decodePartition(row, column + halfMi, half, topRight)
        this.#decodePartition(row + halfMi, column, half, bottomLeft)
        this.#decodePartition(row + halfMi, column + halfMi, half, bottomRight)
      }
    } else if (partition === 4) {
      this.#decodeBlock(row, column, half, half, 63)
      this.#decodeBlock(row, column + halfMi, half, half, edges.vertical[1])
      this.#decodeBlock(row + halfMi, column, size, half, edges.horizontal[1])
    } else if (partition === 5) {
      this.#decodeBlock(row, column, size, half, edges.horizontal[0])
      this.#decodeBlock(row + halfMi, column, half, half, edges.vertical[0])
      this.#decodeBlock(row + halfMi, column + halfMi, half, half, 0)
    } else if (partition === 6) {
      this.#decodeBlock(row, column, half, half, 63)
      this.#decodeBlock(row + halfMi, column, half, half, edges.horizontal[1])
      this.#decodeBlock(row, column + halfMi, half, size, edges.vertical[1])
    } else if (partition === 7) {
      this.#decodeBlock(row, column, half, size, edges.vertical[0])
      this.#decodeBlock(row, column + halfMi, half, half, edges.horizontal[0])
      this.#decodeBlock(row + halfMi, column + halfMi, half, half, 0)
    } else if (partition === 8 || partition === 9) {
      const quarter = size >> 2
      const quarterMi = quarter >> 2
      for (let index = 0; index < 4; index += 1) {
        const childRow = row + (partition === 8 ? index * quarterMi : 0)
        const childColumn = column + (partition === 9 ? index * quarterMi : 0)
        if (childRow < this.#miRows && childColumn < this.#miColumns) {
          this.#decodeBlock(
            childRow,
            childColumn,
            partition === 8 ? size : quarter,
            partition === 8 ? quarter : size,
            partition === 8
              ? ([edges.horizontal[0], edges.horizontal4, 56, edges.horizontal[1]][index] ?? 0)
              : ([edges.vertical[0], edges.vertical4, 7, edges.vertical[1]][index] ?? 0),
          )
        }
      }
    } else throw invalidInput(`Invalid AV1 partition ${partition}`)
  }

  #readSegmentId(row: number, column: number, skip: boolean): number {
    const segmentation = this.#frame.header.segmentation
    if (!segmentation.enabled || segmentation.lastActiveId === 0) return 0
    const aboveAvailable = row > this.#tile.miRowStart
    const leftAvailable = column > this.#tile.miColumnStart
    let predictor = 0
    let context = 0
    if (aboveAvailable && leftAvailable) {
      const above = this.#segmentIds[this.#lumaContextIndex(row - 1, column)] ?? 0
      const left = this.#segmentIds[this.#lumaContextIndex(row, column - 1)] ?? 0
      const aboveLeft = this.#segmentIds[this.#lumaContextIndex(row - 1, column - 1)] ?? 0
      context =
        above === left && left === aboveLeft
          ? 2
          : above === left || left === aboveLeft || above === aboveLeft
            ? 1
            : 0
      predictor = above === aboveLeft ? above : left
    } else if (aboveAvailable) {
      predictor = this.#segmentIds[this.#lumaContextIndex(row - 1, column)] ?? 0
    } else if (leftAvailable) {
      predictor = this.#segmentIds[this.#lumaContextIndex(row, column - 1)] ?? 0
    }
    if (skip) return predictor
    const segmentIdCdf = this.#segmentIdCdfs[context]
    if (!segmentIdCdf) throw invalidInput('AV1 segment ID context is invalid')
    const difference = this.#symbols.readSymbol(segmentIdCdf)
    const segmentId = negDeinterleave(difference, predictor, segmentation.lastActiveId + 1)
    if (segmentId < 0 || segmentId > segmentation.lastActiveId) {
      throw invalidInput(`Invalid AV1 segment ID ${segmentId} at block ${column},${row}`)
    }
    return segmentId
  }

  #storeSegmentId(
    row: number,
    column: number,
    blockRows: number,
    blockColumns: number,
    segmentId: number,
  ): void {
    if (this.#segmentIds.length === 0) return
    const rowEnd = Math.min(row + blockRows, this.#tile.miRowEnd, this.#miRows)
    const columnEnd = Math.min(column + blockColumns, this.#tile.miColumnEnd, this.#miColumns)
    for (let contextRow = row; contextRow < rowEnd; contextRow += 1) {
      const start = this.#lumaContextIndex(contextRow, column)
      this.#segmentIds.fill(segmentId, start, start + columnEnd - column)
    }
  }

  #decodeBlock(
    row: number,
    column: number,
    width: number,
    height: number,
    intraEdgeFlags: number,
  ): void {
    if (row >= this.#miRows || column >= this.#miColumns) return
    const blockColumns = width >> 2
    const blockRows = height >> 2
    const aboveSkip =
      row > this.#tile.miRowStart ? (this.#skips[this.#lumaContextIndex(row - 1, column)] ?? 0) : 0
    const leftSkip =
      column > this.#tile.miColumnStart
        ? (this.#skips[this.#lumaContextIndex(row, column - 1)] ?? 0)
        : 0
    const skipMode =
      this.#inter && this.#frame.header.inter?.skipModePresent && width >= 8 && height >= 8
        ? this.#inter.readSkipMode(this.#symbols, row, column)
        : false
    const skipCdf = this.#skipCdfs[aboveSkip + leftSkip]
    if (!skipCdf) throw invalidInput('AV1 skip context is invalid')
    const skip = skipMode ? 1 : this.#symbols.readSymbol(skipCdf)
    const segmentId = this.#readSegmentId(row, column, skip === 1)
    this.#storeSegmentId(row, column, blockRows, blockColumns, segmentId)
    this.#readCdefIndex(row, column, width, height, skip === 1)
    this.#readDeltaQuantizer(row, column, width, height, skip === 1)
    this.#blockQuantizer = Math.max(
      0,
      Math.min(255, this.#currentQuantizer + (this.#segmentQuantizerDeltas[segmentId] ?? 0)),
    )
    const useIntrabc =
      this.#frame.header.allowIntrabc && this.#symbols.readSymbol(this.#intrabcCdf) === 1
    if (useIntrabc) {
      this.#decodePredictedBlock(row, column, width, height, skip, intraEdgeFlags)
      return
    }
    const aboveMode =
      row > this.#tile.miRowStart ? (this.#yModes[this.#lumaContextIndex(row - 1, column)] ?? 0) : 0
    const leftMode =
      column > this.#tile.miColumnStart
        ? (this.#yModes[this.#lumaContextIndex(row, column - 1)] ?? 0)
        : 0
    let yMode: number
    if (this.#inter) {
      const above = row > 0 ? this.#intraFlags[this.#lumaContextIndex(row - 1, column)] : undefined
      const left =
        column > 0 ? this.#intraFlags[this.#lumaContextIndex(row, column - 1)] : undefined
      yMode = skipMode ? -1 : this.#inter.read(this.#symbols, above, left, width, height)
      if (yMode === -1) {
        if (!this.#references) throw invalidInput('Missing AV1 motion references')
        const reference = this.#inter.predict(
          this.#symbols,
          this.#sequence,
          this.#frame.header,
          this.#references,
          row,
          column,
          width,
          height,
          row > 0 ? (this.#blockWidths[this.#lumaContextIndex(row - 1, column)] ?? 0) : 0,
          column > 0 ? (this.#blockHeights[this.#lumaContextIndex(row, column - 1)] ?? 0) : 0,
          skip,
          skipMode,
        )
        this.#decodePredictedBlock(row, column, width, height, skip, intraEdgeFlags, reference)
        return
      }
    } else {
      const aboveContext = intraModeContexts[aboveMode]
      const leftContext = intraModeContexts[leftMode]
      if (aboveContext === undefined || leftContext === undefined) {
        throw invalidInput('AV1 intra mode context is invalid')
      }
      const yModeKey = aboveContext * 5 + leftContext
      let yModeCdf = this.#yModeCdfs[yModeKey]
      if (!yModeCdf) {
        const defaults = keyframeModeDefaults[aboveContext]?.[leftContext]
        if (!defaults) throw invalidInput('AV1 keyframe mode CDF is missing')
        yModeCdf = cdf(defaults)
        this.#yModeCdfs[yModeKey] = yModeCdf
      }
      yMode = this.#symbols.readSymbol(yModeCdf)
    }
    if (yMode > 12) throw invalidInput(`Invalid AV1 luma intra mode ${yMode}`)
    const yAngleDelta = this.#readAngleDelta(yMode, width, height)
    const yEdgeSmooth = (aboveMode >= 9 && aboveMode <= 11) || (leftMode >= 9 && leftMode <= 11)

    const hasChroma =
      !this.#sequence.monochrome &&
      !(this.#chromaShiftY === 1 && height === 4 && (row & 1) === 0) &&
      !(this.#chromaShiftX === 1 && width === 4 && (column & 1) === 0)
    let uvMode = 0
    let cflAlphaU = 0
    let cflAlphaV = 0
    if (hasChroma) {
      const maximumBlockDimension = Math.max(width, height)
      const cflAllowed = this.#frame.header.codedLossless
        ? Math.max(4, width >> this.#chromaShiftX) === 4 &&
          Math.max(4, height >> this.#chromaShiftY) === 4
        : maximumBlockDimension <= 32 &&
          (maximumBlockDimension < 32 || Math.min(width, height) >= 8)
      const uvModeKey = Number(cflAllowed) * 13 + yMode
      let uvModeCdf = this.#uvModeCdfs[uvModeKey]
      if (!uvModeCdf) {
        const defaults = (cflAllowed ? uvModeDefaults : uvModeNoCflDefaults)[yMode]
        if (!defaults) throw invalidInput('AV1 chroma mode CDF is missing')
        uvModeCdf = cdf(defaults)
        this.#uvModeCdfs[uvModeKey] = uvModeCdf
      }
      uvMode = this.#symbols.readSymbol(uvModeCdf)
      if (uvMode > 13) throw invalidInput(`Invalid AV1 chroma intra mode ${uvMode}`)
      if (uvMode === 13) {
        const alphas = this.#readCflAlphas()
        cflAlphaU = alphas[0]
        cflAlphaV = alphas[1]
      }
    }
    const uvAngleDelta = this.#readAngleDelta(uvMode, width, height)
    const chromaRow = row >> this.#chromaShiftY
    const chromaColumn = column >> this.#chromaShiftX
    const aboveUvMode =
      hasChroma && chromaRow > this.#tile.miRowStart >> this.#chromaShiftY
        ? (this.#uvModes[this.#chromaContextIndex(chromaRow - 1, chromaColumn)] ?? 0)
        : 0
    const leftUvMode =
      hasChroma && chromaColumn > this.#tile.miColumnStart >> this.#chromaShiftX
        ? (this.#uvModes[this.#chromaContextIndex(chromaRow, chromaColumn - 1)] ?? 0)
        : 0
    const uvEdgeSmooth =
      (aboveUvMode >= 9 && aboveUvMode <= 11) || (leftUvMode >= 9 && leftUvMode <= 11)
    let yPaletteColors: PaletteColors | undefined
    let uvPaletteColors: PaletteColors | undefined
    let vPaletteColors: Uint16Array | undefined
    if (
      this.#frame.header.allowScreenContentTools &&
      Math.max(width, height) <= 64 &&
      width + height >= 16
    ) {
      const sizeContext = Math.log2(width) + Math.log2(height) - 6
      if (!Number.isInteger(sizeContext) || sizeContext < 0 || sizeContext > 6) {
        throw invalidInput('AV1 palette block-size context is invalid')
      }
      if (yMode === 0) {
        const aboveSize =
          row > this.#tile.miRowStart
            ? (this.#paletteSizes[0][column - this.#contextMiColumnStart] ?? 0)
            : 0
        const leftSize =
          column > this.#tile.miColumnStart
            ? (this.#paletteSizes[0][this.#paletteLeftIndex(row)] ?? 0)
            : 0
        const paletteCdf =
          this.#paletteYModeCdfs[sizeContext]?.[Number(aboveSize > 0) + Number(leftSize > 0)]
        if (!paletteCdf) throw invalidInput('AV1 luma palette context is invalid')
        if (this.#symbols.readSymbol(paletteCdf) === 1) {
          yPaletteColors = this.#readPaletteColors(0, sizeContext, row, column)
        }
      }
      if (hasChroma && uvMode === 0) {
        const paletteCdf = this.#paletteUvModeCdfs[Number(yPaletteColors !== undefined)]
        if (!paletteCdf) throw invalidInput('AV1 chroma palette context is invalid')
        if (this.#symbols.readSymbol(paletteCdf) === 1) {
          uvPaletteColors = this.#readPaletteColors(1, sizeContext, row, column)
          vPaletteColors = this.#readPaletteV(uvPaletteColors.size)
        }
      }
    }
    let filterMode: number | undefined
    if (
      yMode === 0 &&
      !yPaletteColors &&
      this.#sequence.enableFilterIntra &&
      width <= 32 &&
      height <= 32
    ) {
      const filterKey = width * 256 + height
      let filterCdf = this.#filterCdfs.get(filterKey)
      if (!filterCdf) {
        const probability =
          filterIntraProbability[29 - Math.clz32(width)]?.[29 - Math.clz32(height)]
        if (probability === undefined) {
          throw unsupportedOperation(`Unsupported AV1 filter-intra size ${width}x${height}`)
        }
        const defaults = [probability, 32768, 0]
        filterCdf = cdf(defaults)
        this.#filterCdfs.set(filterKey, filterCdf)
      }
      if (this.#symbols.readSymbol(filterCdf) !== 0) {
        filterMode = this.#symbols.readSymbol(this.#filterModeCdf)
        if (filterMode > 4) throw invalidInput(`Invalid AV1 filter-intra mode ${filterMode}`)
      }
    }

    const codedWidth = Math.min(width, (this.#miColumns - column) * 4)
    const codedHeight = Math.min(height, (this.#miRows - row) * 4)
    const chromaWidth = Math.max(4, width >> this.#chromaShiftX)
    const chromaHeight = Math.max(4, height >> this.#chromaShiftY)
    const chromaRoundX = (1 << this.#chromaShiftX) - 1
    const chromaRoundY = (1 << this.#chromaShiftY) - 1
    const codedChromaWidth = Math.min(
      chromaWidth,
      (((codedWidth >> 2) + chromaRoundX) >> this.#chromaShiftX) * 4,
    )
    const codedChromaHeight = Math.min(
      chromaHeight,
      (((codedHeight >> 2) + chromaRoundY) >> this.#chromaShiftY) * 4,
    )
    const yPalette: PalettePlane | undefined = yPaletteColors
      ? {
          ...yPaletteColors,
          indices: this.#readPaletteIndices(
            0,
            yPaletteColors.size,
            width,
            height,
            codedWidth,
            codedHeight,
          ),
        }
      : undefined
    const uvPalette: PalettePlane | undefined = uvPaletteColors
      ? {
          ...uvPaletteColors,
          indices: this.#readPaletteIndices(
            1,
            uvPaletteColors.size,
            chromaWidth,
            chromaHeight,
            codedChromaWidth,
            codedChromaHeight,
          ),
        }
      : undefined
    const lumaTransform = this.#transformShape(row, column, width, height)
    const lumaResidualLargerThanTransform =
      width > lumaTransform.width || height > lumaTransform.height
    if (yPalette) {
      this.#paintPalette(0, column * 4, row * 4, width, height, yPalette.colors, yPalette.indices)
    }
    if (uvPalette && vPaletteColors) {
      const startX = (column >> this.#chromaShiftX) * 4
      const startY = (row >> this.#chromaShiftY) * 4
      this.#paintPalette(
        1,
        startX,
        startY,
        chromaWidth,
        chromaHeight,
        uvPalette.colors,
        uvPalette.indices,
      )
      this.#paintPalette(
        2,
        startX,
        startY,
        chromaWidth,
        chromaHeight,
        vPaletteColors,
        uvPalette.indices,
      )
    }
    const chromaTransform: TransformShape = this.#frame.header.codedLossless
      ? { width: 4, height: 4 }
      : {
          width: Math.min(chromaWidth, 32) as TransformDimension,
          height: Math.min(chromaHeight, 32) as TransformDimension,
        }
    const chromaResidualLargerThanTransform =
      chromaWidth > chromaTransform.width || chromaHeight > chromaTransform.height
    for (let chunkY = 0; chunkY < codedHeight; chunkY += 64) {
      for (let chunkX = 0; chunkX < codedWidth; chunkX += 64) {
        const chunkWidth = Math.min(64, codedWidth - chunkX)
        const chunkHeight = Math.min(64, codedHeight - chunkY)
        // AV1 transform_block sets MaxLumaW/H to the end of the last
        // reconstructed transform. CfL needs all those samples, even
        // when a transform straddles the right or bottom frame edge.
        let lumaWidth = codedWidth,
          lumaHeight = codedHeight
        if (
          uvMode === 13 &&
          (codedWidth % lumaTransform.width || codedHeight % lumaTransform.height)
        ) {
          lumaWidth = Math.ceil(codedWidth / lumaTransform.width) * lumaTransform.width
          lumaHeight = Math.ceil(codedHeight / lumaTransform.height) * lumaTransform.height
          this.#cflEdge = this.#startCflEdge(column * 4, row * 4, lumaWidth, lumaHeight, !!yPalette)
        }
        this.#decodePlane(
          0,
          row * 4 + chunkY,
          column * 4 + chunkX,
          chunkWidth,
          chunkHeight,
          lumaResidualLargerThanTransform,
          lumaTransform,
          skip === 1,
          yMode,
          yAngleDelta,
          yEdgeSmooth,
          this.#transformEdgeFlags(
            chunkX,
            chunkY,
            codedWidth,
            codedHeight,
            chunkWidth,
            chunkHeight,
            (intraEdgeFlags & EDGE_LUMA_TOP_RIGHT) !== 0,
            (intraEdgeFlags & EDGE_LUMA_BOTTOM_LEFT) !== 0,
          ),
          yPalette !== undefined,
          filterMode,
        )
        if (hasChroma) {
          const chromaChunkX = chunkX >> this.#chromaShiftX
          const chromaChunkY = chunkY >> this.#chromaShiftY
          const chromaChunkWidth = chunkWidth >> this.#chromaShiftX
          const chromaChunkHeight = chunkHeight >> this.#chromaShiftY
          const chromaX = (column >> this.#chromaShiftX) * 4 + chromaChunkX
          const chromaY = (row >> this.#chromaShiftY) * 4 + chromaChunkY
          // CfL blocks fit one chroma transform. Both planes use the same luma samples.
          const cflAverage =
            uvMode === 13
              ? this.#prepareChromaFromLuma(
                  chromaX,
                  chromaY,
                  chromaTransform.width,
                  chromaTransform.height,
                  column * 4 + lumaWidth,
                  row * 4 + lumaHeight,
                )
              : 0
          if (this.#cflEdge) this.#finishCflEdge(column * 4, row * 4, codedWidth, codedHeight)
          const chromaEdges = this.#transformEdgeFlags(
            chromaChunkX,
            chromaChunkY,
            codedChromaWidth,
            codedChromaHeight,
            chromaChunkWidth,
            chromaChunkHeight,
            (intraEdgeFlags & this.#chromaTopRightEdge) !== 0,
            (intraEdgeFlags & this.#chromaBottomLeftEdge) !== 0,
          )
          this.#decodePlane(
            1,
            chromaY,
            chromaX,
            chromaChunkWidth,
            chromaChunkHeight,
            chromaResidualLargerThanTransform,
            chromaTransform,
            skip === 1,
            uvMode,
            uvAngleDelta,
            uvEdgeSmooth,
            chromaEdges,
            uvPalette !== undefined,
            undefined,
            cflAlphaU,
            cflAverage,
          )
          this.#decodePlane(
            2,
            chromaY,
            chromaX,
            chromaChunkWidth,
            chromaChunkHeight,
            chromaResidualLargerThanTransform,
            chromaTransform,
            skip === 1,
            uvMode,
            uvAngleDelta,
            uvEdgeSmooth,
            chromaEdges,
            uvPalette !== undefined,
            undefined,
            cflAlphaV,
            cflAverage,
          )
        }
      }
    }
    this.#storePaletteContexts(row, column, blockRows, blockColumns, yPalette, uvPalette)
    // The transform loop has already set both transform extents.
    const rows = codedHeight >> 2
    const columns = codedWidth >> 2
    for (let localRow = 0; localRow < rows; localRow++) {
      const start = this.#lumaContextIndex(row + localRow, column)
      for (let i = start; i < start + columns; i++) {
        this.#blockWidths[i] = width
        this.#blockHeights[i] = height
        this.#skips[i] = skip
        this.#yModes[i] = yMode
        this.#intraFlags[i] = 1
      }
    }
    if (hasChroma) {
      const chromaRows = codedChromaHeight >> 2
      const chromaColumns = codedChromaWidth >> 2
      for (let localRow = 0; localRow < chromaRows; localRow++) {
        const start = this.#chromaContextIndex(chromaRow + localRow, chromaColumn)
        for (let i = start; i < start + chromaColumns; i++) this.#uvModes[i] = uvMode
      }
    }
  }

  #addIntrabcMotionCandidate(row: number, column: number, weight: number): void {
    if (
      row < this.#tile.miRowStart ||
      row >= this.#tile.miRowEnd ||
      column < this.#tile.miColumnStart ||
      column >= this.#tile.miColumnEnd
    ) {
      return
    }
    const index = this.#lumaContextIndex(row, column)
    if ((this.#blockWidths[index] ?? 0) === 0 || this.#intraFlags[index] !== 0) return
    const motionX = this.#motionX[index] ?? 0
    const motionY = this.#motionY[index] ?? 0
    for (let candidate = 0; candidate < this.#motionCandidateCount; candidate += 1) {
      if (
        this.#motionCandidateX[candidate] === motionX &&
        this.#motionCandidateY[candidate] === motionY
      ) {
        this.#motionCandidateWeights[candidate] =
          (this.#motionCandidateWeights[candidate] ?? 0) + weight
        return
      }
    }
    if (this.#motionCandidateCount >= this.#motionCandidateX.length) return
    this.#motionCandidateX[this.#motionCandidateCount] = motionX
    this.#motionCandidateY[this.#motionCandidateCount] = motionY
    this.#motionCandidateWeights[this.#motionCandidateCount] = weight
    this.#motionCandidateCount += 1
  }

  #scanIntrabcMotionRow(
    row: number,
    column: number,
    blockColumns: number,
    rowOffset: number,
    maximumRowOffset: number,
  ): number {
    const end = Math.min(blockColumns, this.#miColumns - column, 16)
    let columnOffset = 0
    if (Math.abs(rowOffset) > 1) {
      columnOffset = 1
      if ((column & 1) !== 0 && blockColumns < 2) columnOffset -= 1
    }
    let processedRows = 0
    for (let offset = 0; offset < end; ) {
      const index = this.#lumaContextIndex(row + rowOffset, column + columnOffset + offset)
      const candidateColumns = Math.max(1, (this.#blockWidths[index] ?? 0) >> 2)
      const candidateRows = Math.max(1, (this.#blockHeights[index] ?? 0) >> 2)
      let length = Math.min(blockColumns, candidateColumns)
      if (blockColumns >= 16) length = Math.max(4, length)
      else if (Math.abs(rowOffset) > 1) length = Math.max(2, length)
      let weight = 2
      if (blockColumns >= 2 && blockColumns <= candidateColumns) {
        const increment = Math.min(-maximumRowOffset + rowOffset + 1, candidateRows)
        weight = Math.max(weight, increment)
        processedRows = increment - rowOffset - 1
      }
      this.#addIntrabcMotionCandidate(
        row + rowOffset,
        column + columnOffset + offset,
        length * weight,
      )
      offset += length
    }
    return processedRows
  }

  #scanIntrabcMotionColumn(
    row: number,
    column: number,
    blockRows: number,
    columnOffset: number,
    maximumColumnOffset: number,
  ): number {
    const end = Math.min(blockRows, this.#miRows - row, 16)
    let rowOffset = 0
    if (Math.abs(columnOffset) > 1) {
      rowOffset = 1
      if ((row & 1) !== 0 && blockRows < 2) rowOffset -= 1
    }
    let processedColumns = 0
    for (let offset = 0; offset < end; ) {
      const index = this.#lumaContextIndex(row + rowOffset + offset, column + columnOffset)
      const candidateColumns = Math.max(1, (this.#blockWidths[index] ?? 0) >> 2)
      const candidateRows = Math.max(1, (this.#blockHeights[index] ?? 0) >> 2)
      let length = Math.min(blockRows, candidateRows)
      if (blockRows >= 16) length = Math.max(4, length)
      else if (Math.abs(columnOffset) > 1) length = Math.max(2, length)
      let weight = 2
      if (blockRows >= 2 && blockRows <= candidateRows) {
        const increment = Math.min(-maximumColumnOffset + columnOffset + 1, candidateColumns)
        weight = Math.max(weight, increment)
        processedColumns = increment - columnOffset - 1
      }
      this.#addIntrabcMotionCandidate(
        row + rowOffset + offset,
        column + columnOffset,
        length * weight,
      )
      offset += length
    }
    return processedColumns
  }

  #sortIntrabcMotionCandidates(start: number, end: number): void {
    for (let index = start + 1; index < end; index += 1) {
      const motionX = this.#motionCandidateX[index] ?? 0
      const motionY = this.#motionCandidateY[index] ?? 0
      const weight = this.#motionCandidateWeights[index] ?? 0
      let target = index
      while (target > start && (this.#motionCandidateWeights[target - 1] ?? 0) < weight) {
        this.#motionCandidateX[target] = this.#motionCandidateX[target - 1] ?? 0
        this.#motionCandidateY[target] = this.#motionCandidateY[target - 1] ?? 0
        this.#motionCandidateWeights[target] = this.#motionCandidateWeights[target - 1] ?? 0
        target -= 1
      }
      this.#motionCandidateX[target] = motionX
      this.#motionCandidateY[target] = motionY
      this.#motionCandidateWeights[target] = weight
    }
  }

  #intrabcReferenceMotion(
    row: number,
    column: number,
    blockRows: number,
    blockColumns: number,
    topRightAvailable: boolean,
  ): readonly [number, number] {
    this.#motionCandidateCount = 0
    const rowAdjustment = blockRows < 2 && (row & 1) !== 0 ? 1 : 0
    const columnAdjustment = blockColumns < 2 && (column & 1) !== 0 ? 1 : 0
    let maximumRowOffset = 0
    let maximumColumnOffset = 0
    if (row > this.#tile.miRowStart) {
      maximumRowOffset = Math.max(
        blockRows < 2 ? -4 + rowAdjustment : -6 + rowAdjustment,
        this.#tile.miRowStart - row,
      )
    }
    if (column > this.#tile.miColumnStart) {
      maximumColumnOffset = Math.max(
        blockColumns < 2 ? -4 + columnAdjustment : -6 + columnAdjustment,
        this.#tile.miColumnStart - column,
      )
    }
    let processedRows = 0
    let processedColumns = 0
    if (Math.abs(maximumRowOffset) >= 1) {
      processedRows = this.#scanIntrabcMotionRow(row, column, blockColumns, -1, maximumRowOffset)
    }
    if (Math.abs(maximumColumnOffset) >= 1) {
      processedColumns = this.#scanIntrabcMotionColumn(
        row,
        column,
        blockRows,
        -1,
        maximumColumnOffset,
      )
    }
    if (topRightAvailable) this.#addIntrabcMotionCandidate(row - 1, column + blockColumns, 4)
    const nearestCount = this.#motionCandidateCount
    for (let index = 0; index < nearestCount; index += 1) {
      this.#motionCandidateWeights[index] = (this.#motionCandidateWeights[index] ?? 0) + 640
    }
    this.#addIntrabcMotionCandidate(row - 1, column - 1, 4)
    for (let distance = 2; distance <= 3; distance += 1) {
      const rowOffset = -(distance << 1) + 1 + rowAdjustment
      const columnOffset = -(distance << 1) + 1 + columnAdjustment
      if (
        Math.abs(rowOffset) <= Math.abs(maximumRowOffset) &&
        Math.abs(rowOffset) > processedRows
      ) {
        processedRows = this.#scanIntrabcMotionRow(
          row,
          column,
          blockColumns,
          rowOffset,
          maximumRowOffset,
        )
      }
      if (
        Math.abs(columnOffset) <= Math.abs(maximumColumnOffset) &&
        Math.abs(columnOffset) > processedColumns
      ) {
        processedColumns = this.#scanIntrabcMotionColumn(
          row,
          column,
          blockRows,
          columnOffset,
          maximumColumnOffset,
        )
      }
    }
    this.#sortIntrabcMotionCandidates(0, nearestCount)
    this.#sortIntrabcMotionCandidates(nearestCount, this.#motionCandidateCount)
    if (this.#motionCandidateCount > 0) {
      return [this.#motionCandidateX[0] ?? 0, this.#motionCandidateY[0] ?? 0]
    }
    const superblockMi = this.#sequence.use128x128Superblock ? 32 : 16
    return row - superblockMi < this.#tile.miRowStart
      ? [-(superblockMi * 4 + 256) * 8, 0]
      : [0, -(superblockMi * 4) * 8]
  }

  // AV1 build_prediction. A chroma unit shared by several 4x4 luma
  // blocks uses each block's motion unless one block was intra coded.
  #predictSharedChroma(
    plane: Av1FilterPlane,
    i: number,
    row: number,
    column: number,
    width: number,
    height: number,
  ) {
    const motion = this.#inter?.motion
    const inter = this.#frame.header.inter
    if (!motion || !inter || !this.#references)
      throw invalidInput('Missing AV1 chroma motion state')
    const sx = this.#chromaShiftX,
      sy = this.#chromaShiftY
    const startX = column & ~sx,
      startY = row & ~sy
    const w = width >> sx,
      h = height >> sy
    const chromaWidth = Math.max(4, w),
      chromaHeight = Math.max(4, h)
    for (let r = 0; r < chromaHeight; r += h) {
      for (let c = 0; c < chromaWidth; c += w) {
        if (!(av1MotionAt(motion, startX + c / w, startY + r / h) & 7)) return false
      }
    }
    for (let r = 0; r < chromaHeight; r += h) {
      for (let c = 0; c < chromaWidth; c += w) {
        const x = startX + c / w,
          y = startY + r / h
        const info = av1MotionAt(motion, x, y)
        const slot = inter.refFrameIdx[(info & 7) - 1]
        const ref = slot === undefined ? undefined : this.#references[slot]?.decoded
        if (!ref) throw invalidInput('Missing AV1 chroma motion reference')
        const { frameWidth, frameHeight } = this.#frame.header
        predictAv1Neighbor(
          plane,
          i,
          ref,
          frameWidth,
          frameHeight,
          (column >> sx) * 4 + c,
          (row >> sy) * 4 + r,
          w,
          h,
          av1MotionAt(motion, x, y, 1),
          av1MotionAt(motion, x, y, 2),
          sx,
          sy,
          info,
          this.#sequence.bitDepth,
        )
      }
    }
    return true
  }

  #decodePredictedBlock(
    row: number,
    column: number,
    width: number,
    height: number,
    skip: number,
    intraEdgeFlags: number,
    reference?: Av1DecodedFrame,
  ): void {
    const blockColumns = width >> 2
    const blockRows = height >> 2
    const hasChroma =
      !this.#sequence.monochrome &&
      !(this.#chromaShiftY === 1 && height === 4 && (row & 1) === 0) &&
      !(this.#chromaShiftX === 1 && width === 4 && (column & 1) === 0)
    let motionX = 0,
      motionY = 0
    if (!reference) {
      ;[motionX, motionY] = this.#intrabcReferenceMotion(
        row,
        column,
        blockRows,
        blockColumns,
        (intraEdgeFlags & EDGE_LUMA_TOP_RIGHT) !== 0,
      )
      const joint = this.#symbols.readSymbol(this.#motionVectorJointCdf)
      if ((joint & 2) !== 0) motionY += this.#readMotionVectorComponent(0)
      if ((joint & 1) !== 0) motionX += this.#readMotionVectorComponent(1)
      ;[motionX, motionY] = this.#clipIntrabcMotionVector(
        row,
        column,
        blockRows,
        blockColumns,
        hasChroma,
        motionX,
        motionY,
      )
    }
    const codedWidth = Math.min(width, (this.#miColumns - column) * 4)
    const codedHeight = Math.min(height, (this.#miRows - row) * 4)
    const lumaTransform =
      this.#frame.header.transformMode === '4x4'
        ? ({ width: 4, height: 4 } as const)
        : maximumTransformShape(width, height)
    if (
      skip === 0 &&
      this.#frame.header.transformMode === 'select' &&
      Math.max(lumaTransform.width, lumaTransform.height) > 4
    ) {
      this.#readIntrabcTransformPartitions(row, column, width, height)
    } else {
      this.#storeTransformPartition(row, column, height, width, lumaTransform)
    }

    const chromaWidth = Math.max(4, width >> this.#chromaShiftX)
    const chromaHeight = Math.max(4, height >> this.#chromaShiftY)
    const chromaRoundX = (1 << this.#chromaShiftX) - 1
    const chromaRoundY = (1 << this.#chromaShiftY) - 1
    const codedChromaWidth = Math.min(
      chromaWidth,
      (((codedWidth >> 2) + chromaRoundX) >> this.#chromaShiftX) * 4,
    )
    const codedChromaHeight = Math.min(
      chromaHeight,
      (((codedHeight >> 2) + chromaRoundY) >> this.#chromaShiftY) * 4,
    )
    const chromaTransform = this.#frame.header.codedLossless
      ? lumaTransform
      : adjustedChromaTransformShape(chromaWidth, chromaHeight)

    if (reference) {
      const mode = this.#inter
      if (!mode) throw invalidInput('Missing AV1 motion state')
      for (let i = 0; i < (hasChroma ? 3 : 1); i++) {
        const plane = this.#planes[i]
        if (!plane) throw invalidInput('Missing AV1 prediction plane')
        if (
          i &&
          (width >> this.#chromaShiftX < 4 || height >> this.#chromaShiftY < 4) &&
          this.#predictSharedChroma(plane, i, row, column, width, height)
        )
          continue
        const x = (column >> (i ? this.#chromaShiftX : 0)) * 4
        const y = (row >> (i ? this.#chromaShiftY : 0)) * 4
        const src = i === 0 ? reference.y : i === 1 ? reference.u : reference.v
        const stride = i === 0 ? reference.yStride : reference.chromaStride
        const w = i === 0 ? width : chromaWidth
        const h = i === 0 ? height : chromaHeight
        const sw = i === 0 ? reference.width : reference.chromaWidth
        const sh = i === 0 ? reference.height : reference.chromaHeight
        const shiftX = i ? this.#chromaShiftX : 0
        const shiftY = i ? this.#chromaShiftY : 0
        const { frameWidth, frameHeight } = this.#frame.header
        if (reference.width !== frameWidth || reference.height !== frameHeight) {
          predictAv1ScaledPlane(
            plane,
            src,
            stride,
            sw,
            sh,
            x,
            y,
            w,
            h,
            mode.search.x,
            mode.search.y,
            shiftX,
            shiftY,
            mode.filterX,
            mode.filterY,
            this.#sequence.bitDepth,
            reference.width,
            reference.height,
            frameWidth,
            frameHeight,
          )
        } else if (mode.warp && w >= 8 && h >= 8) {
          predictAv1WarpPlane(
            plane,
            src,
            stride,
            sw,
            sh,
            x,
            y,
            w,
            h,
            shiftX,
            shiftY,
            this.#sequence.bitDepth,
            mode.warp,
          )
        } else {
          predictAv1InterPlane(
            plane,
            src,
            stride,
            sw,
            sh,
            x,
            y,
            w,
            h,
            mode.search.x,
            mode.search.y,
            shiftX,
            shiftY,
            mode.filterX,
            mode.filterY,
            this.#sequence.bitDepth,
            false,
            mode.secondReference ? mode.scratch : undefined,
          )
          const second = mode.secondReference
          if (second) {
            predictAv1InterPlane(
              plane,
              i === 0 ? second.y : i === 1 ? second.u : second.v,
              i === 0 ? second.yStride : second.chromaStride,
              sw,
              sh,
              x,
              y,
              w,
              h,
              mode.search.x2,
              mode.search.y2,
              shiftX,
              shiftY,
              mode.filterX,
              mode.filterY,
              this.#sequence.bitDepth,
              false,
              mode.scratch,
              mode.weight,
              mode.mask,
              i === 0 ? mode.differenceSign : -1,
            )
          }
        }
        if (mode.overlap && this.#references && this.#frame.header.inter) {
          blendAv1Overlap(
            plane,
            i,
            mode.overlap,
            this.#frame.header.inter.refFrameIdx,
            this.#references,
            x,
            y,
            w,
            h,
            shiftX,
            shiftY,
            this.#sequence.bitDepth,
            frameWidth,
            frameHeight,
          )
        }
        if (mode.interIntraMode >= 0) {
          // This inter block cannot use chroma-from-luma. Reuse that
          // scratch for the translated prediction while generating intra.
          const saved = this.#cflSamples
          const rows = Math.min(h, plane.height - y),
            columns = Math.min(w, plane.width - x)
          for (let r = 0; r < rows; r++) {
            const start = (y + r) * plane.stride + x
            for (let c = 0; c < columns; c++) saved[r * w + c] = plane.data[start + c] ?? 0
          }
          const index = i === 0 ? 0 : i === 1 ? 1 : 2
          const prediction = mode.interIntraMode
          if (prediction === 0) this.#predictDc(index, x, y, w, h, 0, 0)
          else
            this.#predictIntra(
              index,
              plane,
              x,
              y,
              w,
              h,
              prediction === 3 ? 9 : prediction,
              0,
              false,
              false,
              false,
            )
          blendAv1InterIntra(plane, x, y, w, h, shiftX, shiftY, prediction, saved, mode.mask)
        }
      }
    } else this.#copyIntrabcPredictor(row, column, blockRows, blockColumns, motionX, motionY)
    if (skip === 1) {
      this.#storeSkippedPlaneContexts(
        0,
        row * 4,
        column * 4,
        codedHeight,
        codedWidth,
        lumaTransform,
      )
      if (hasChroma) {
        const chromaStartY = (row >> this.#chromaShiftY) * 4
        const chromaStartX = (column >> this.#chromaShiftX) * 4
        this.#storeSkippedPlaneContexts(
          1,
          chromaStartY,
          chromaStartX,
          codedChromaHeight,
          codedChromaWidth,
          chromaTransform,
        )
        this.#storeSkippedPlaneContexts(
          2,
          chromaStartY,
          chromaStartX,
          codedChromaHeight,
          codedChromaWidth,
          chromaTransform,
        )
      }
    } else {
      this.#decodeIntrabcResiduals(
        row,
        column,
        width,
        height,
        codedWidth,
        codedHeight,
        chromaWidth,
        chromaHeight,
        codedChromaWidth,
        codedChromaHeight,
        lumaTransform,
        chromaTransform,
        hasChroma,
      )
    }

    this.#storePaletteContexts(row, column, blockRows, blockColumns, undefined, undefined)
    for (let localRow = 0; localRow < blockRows; localRow += 1) {
      for (let localColumn = 0; localColumn < blockColumns; localColumn += 1) {
        if (row + localRow >= this.#miRows || column + localColumn >= this.#miColumns) continue
        const target = this.#lumaContextIndex(row + localRow, column + localColumn)
        this.#blockWidths[target] = width
        this.#blockHeights[target] = height
        this.#skips[target] = skip
        this.#yModes[target] = 0
        this.#intraFlags[target] = 0
        if (!reference) {
          this.#motionX[target] = motionX
          this.#motionY[target] = motionY
        }
        if (skip === 1) {
          this.#transformWidths[0][target] = width
          this.#transformHeights[0][target] = height
        }
      }
    }
    if (hasChroma) {
      const chromaRow = row >> this.#chromaShiftY
      const chromaColumn = column >> this.#chromaShiftX
      const chromaRows = codedChromaHeight >> 2
      const chromaColumns = codedChromaWidth >> 2
      for (let localRow = 0; localRow < chromaRows; localRow += 1) {
        for (let localColumn = 0; localColumn < chromaColumns; localColumn += 1) {
          const contextRow = chromaRow + localRow
          const contextColumn = chromaColumn + localColumn
          if (
            contextRow >= this.#miRows >> this.#chromaShiftY ||
            contextColumn >= this.#chromaMiColumns
          ) {
            continue
          }
          this.#uvModes[this.#chromaContextIndex(contextRow, contextColumn)] = 0
        }
      }
    }
  }

  #storeTransformPartition(
    row: number,
    column: number,
    height: number,
    width: number,
    transform: TransformShape,
  ): void {
    const rows = height >> 2
    const columns = width >> 2
    for (let localRow = 0; localRow < rows; localRow += 1) {
      for (let localColumn = 0; localColumn < columns; localColumn += 1) {
        const contextRow = row + localRow
        const contextColumn = column + localColumn
        if (contextRow >= this.#miRows || contextColumn >= this.#miColumns) continue
        const index = this.#lumaContextIndex(contextRow, contextColumn)
        this.#transformWidths[0][index] = transform.width
        this.#transformHeights[0][index] = transform.height
      }
    }
  }

  #readIntrabcTransformPartitions(
    row: number,
    column: number,
    blockWidth: number,
    blockHeight: number,
  ): void {
    const transform = maximumTransformShape(blockWidth, blockHeight)
    const codedWidth = Math.min(blockWidth, (this.#miColumns - column) * 4)
    const codedHeight = Math.min(blockHeight, (this.#miRows - row) * 4)
    for (let localY = 0; localY < codedHeight; localY += transform.height) {
      for (let localX = 0; localX < codedWidth; localX += transform.width) {
        this.#readIntrabcTransformTree(
          row + (localY >> 2),
          column + (localX >> 2),
          blockWidth,
          blockHeight,
          transform,
          0,
        )
      }
    }
  }

  #readIntrabcTransformTree(
    row: number,
    column: number,
    blockWidth: number,
    blockHeight: number,
    transform: TransformShape,
    depth: number,
  ): void {
    if (row >= this.#miRows || column >= this.#miColumns) return
    if (depth === 2) {
      this.#storeTransformPartition(row, column, transform.height, transform.width, transform)
      return
    }
    const blockMaximum = Math.min(64, Math.max(blockWidth, blockHeight))
    const blockCategory = Math.log2(blockMaximum) - 2
    const transformMaximum = Math.max(transform.width, transform.height)
    const category =
      Number(transformMaximum !== blockMaximum && blockMaximum > 8) + (4 - blockCategory) * 2
    const above =
      row > this.#tile.miRowStart
        ? (this.#transformWidths[0][this.#lumaContextIndex(row - 1, column)] ?? 64)
        : 64
    const left =
      column > this.#tile.miColumnStart
        ? (this.#transformHeights[0][this.#lumaContextIndex(row, column - 1)] ?? 64)
        : 64
    const context = category * 3 + Number(above < transform.width) + Number(left < transform.height)
    const partitionCdf = this.#transformPartitionCdfs[context]
    if (!partitionCdf) throw invalidInput('AV1 transform-partition context is invalid')
    if (this.#symbols.readSymbol(partitionCdf) === 0) {
      this.#storeTransformPartition(row, column, transform.height, transform.width, transform)
      return
    }
    const child = subTransformShape(transform)
    if (child.width === 4 && child.height === 4) {
      this.#storeTransformPartition(row, column, transform.height, transform.width, child)
      return
    }
    for (let localRow = 0; localRow < transform.height; localRow += child.height) {
      for (let localColumn = 0; localColumn < transform.width; localColumn += child.width) {
        this.#readIntrabcTransformTree(
          row + (localRow >> 2),
          column + (localColumn >> 2),
          blockWidth,
          blockHeight,
          child,
          depth + 1,
        )
      }
    }
  }
  #decodeIntrabcResiduals(
    row: number,
    column: number,
    blockWidth: number,
    blockHeight: number,
    codedWidth: number,
    codedHeight: number,
    chromaWidth: number,
    chromaHeight: number,
    codedChromaWidth: number,
    codedChromaHeight: number,
    lumaTransform: TransformShape,
    chromaTransform: TransformShape,
    hasChroma: boolean,
  ): void {
    const lumaStartY = row * 4
    const lumaStartX = column * 4
    const chromaStartY = (row >> this.#chromaShiftY) * 4
    const chromaStartX = (column >> this.#chromaShiftX) * 4
    const chromaResidualLargerThanTransform =
      chromaWidth > chromaTransform.width || chromaHeight > chromaTransform.height
    for (let unitY = 0; unitY < codedHeight; unitY += 64) {
      for (let unitX = 0; unitX < codedWidth; unitX += 64) {
        const unitWidth = Math.min(64, codedWidth - unitX)
        const unitHeight = Math.min(64, codedHeight - unitY)
        const unitEndX = lumaStartX + unitX + unitWidth
        const unitEndY = lumaStartY + unitY + unitHeight
        for (let localY = 0; localY < unitHeight; localY += lumaTransform.height) {
          for (let localX = 0; localX < unitWidth; localX += lumaTransform.width) {
            this.#decodeIntrabcLumaTransform(
              lumaStartY + unitY + localY,
              lumaStartX + unitX + localX,
              unitEndY,
              unitEndX,
              blockWidth,
              blockHeight,
              lumaTransform,
            )
          }
        }
        if (!hasChroma) continue
        const chromaUnitX = unitX >> this.#chromaShiftX
        const chromaUnitY = unitY >> this.#chromaShiftY
        const chromaUnitWidth = Math.min(
          unitWidth >> this.#chromaShiftX,
          codedChromaWidth - chromaUnitX,
        )
        const chromaUnitHeight = Math.min(
          unitHeight >> this.#chromaShiftY,
          codedChromaHeight - chromaUnitY,
        )
        for (let planeIndex = 1 as 1 | 2; planeIndex < 3; planeIndex += 1) {
          this.#decodePlane(
            planeIndex,
            chromaStartY + chromaUnitY,
            chromaStartX + chromaUnitX,
            chromaUnitWidth,
            chromaUnitHeight,
            chromaResidualLargerThanTransform,
            chromaTransform,
            false,
            0,
            0,
            false,
            0,
            true,
            undefined,
            0,
            0,
            true,
            row,
            column,
          )
        }
      }
    }
  }

  #decodeIntrabcLumaTransform(
    startY: number,
    startX: number,
    endY: number,
    endX: number,
    blockWidth: number,
    blockHeight: number,
    transform: TransformShape,
  ): void {
    if (startY >= endY || startX >= endX) return
    const contextIndex = this.#lumaContextIndex(startY >> 2, startX >> 2)
    const width = coefficientDimension(this.#transformWidths[0][contextIndex] ?? 0)
    const height = coefficientDimension(this.#transformHeights[0][contextIndex] ?? 0)
    if (!width || !height || width > transform.width || height > transform.height) {
      throw invalidInput('AV1 intra-block-copy transform map is invalid')
    }
    if (width === transform.width && height === transform.height) {
      this.#decodePlane(
        0,
        startY,
        startX,
        Math.min(width, endX - startX),
        Math.min(height, endY - startY),
        blockWidth > width || blockHeight > height,
        { width, height },
        false,
        0,
        0,
        false,
        0,
        true,
        undefined,
        0,
        0,
        true,
      )
      return
    }
    const child = subTransformShape(transform)
    for (let localY = 0; localY < transform.height; localY += child.height) {
      for (let localX = 0; localX < transform.width; localX += child.width) {
        this.#decodeIntrabcLumaTransform(
          startY + localY,
          startX + localX,
          endY,
          endX,
          blockWidth,
          blockHeight,
          child,
        )
      }
    }
  }

  #readMotionVectorComponent(component: 0 | 1): number {
    const cdfs = this.#motionVectorCdfs[component]
    const sign = this.#symbols.readSymbol(cdfs.sign)
    const motionClass = this.#symbols.readSymbol(cdfs.class)
    let magnitudeBase: number
    if (motionClass === 0) {
      magnitudeBase = this.#symbols.readSymbol(cdfs.class0)
    } else {
      magnitudeBase = 1 << motionClass
      for (let bit = 0; bit < motionClass; bit += 1) {
        const bitCdf = cdfs.bits[bit]
        if (!bitCdf) throw invalidInput('AV1 motion-vector bit CDF is missing')
        magnitudeBase |= this.#symbols.readSymbol(bitCdf) << bit
      }
    }
    const magnitude = magnitudeBase * 8 + 8
    return sign === 1 ? -magnitude : magnitude
  }

  #clipIntrabcMotionVector(
    row: number,
    column: number,
    blockRows: number,
    blockColumns: number,
    hasChroma: boolean,
    motionX: number,
    motionY: number,
  ): readonly [number, number] {
    let borderLeft = 0
    let borderTop = 0
    if (hasChroma) {
      if (blockColumns < 2 && this.#chromaShiftX === 1) borderLeft += 4
      if (blockRows < 2 && this.#chromaShiftY === 1) borderTop += 4
    }
    let sourceLeft = column * 4 + (motionX >> 3)
    let sourceTop = row * 4 + (motionY >> 3)
    let sourceRight = sourceLeft + blockColumns * 4
    let sourceBottom = sourceTop + blockRows * 4
    const borderRight = ((this.#miColumns + blockColumns - 1) & ~(blockColumns - 1)) * 4
    if (sourceLeft < borderLeft) {
      sourceRight += borderLeft - sourceLeft
      sourceLeft = borderLeft
    } else if (sourceRight > borderRight) {
      sourceLeft -= sourceRight - borderRight
      sourceRight = borderRight
    }
    if (sourceTop < borderTop) {
      sourceBottom += borderTop - sourceTop
      sourceTop = borderTop
    }
    const superblockShift = this.#sequence.use128x128Superblock ? 7 : 6
    const superblockMi = 1 << (superblockShift - 2)
    const superblockLeft = Math.floor(column / superblockMi) * (1 << superblockShift)
    const superblockTop = Math.floor(row / superblockMi) * (1 << superblockShift)
    const superblockSize = 1 << superblockShift
    if (sourceBottom > superblockTop && sourceRight > superblockLeft) {
      if (sourceTop - borderTop >= sourceBottom - superblockTop) {
        sourceTop -= sourceBottom - superblockTop
        sourceBottom = superblockTop
      } else if (sourceLeft - borderLeft >= sourceRight - superblockLeft) {
        sourceLeft -= sourceRight - superblockLeft
        sourceRight = superblockLeft
      }
    }
    if (sourceBottom > superblockTop + superblockSize) {
      sourceTop -= sourceBottom - (superblockTop + superblockSize)
      sourceBottom = superblockTop + superblockSize
    }
    if (sourceBottom > superblockTop && sourceRight > superblockLeft) {
      throw invalidInput('AV1 intra-block-copy motion vector overlaps its superblock')
    }
    return [(sourceLeft - column * 4) * 8, (sourceTop - row * 4) * 8]
  }

  #copyIntrabcPredictor(
    row: number,
    column: number,
    blockRows: number,
    blockColumns: number,
    motionX: number,
    motionY: number,
  ): void {
    const planeCount = this.#sequence.monochrome ? 1 : 3
    for (let planeIndex = 0; planeIndex < planeCount; planeIndex += 1) {
      const shiftX = planeIndex === 0 ? 0 : this.#chromaShiftX
      const shiftY = planeIndex === 0 ? 0 : this.#chromaShiftY
      const width = ((blockColumns + shiftX) >> shiftX) * 4
      const height = ((blockRows + shiftY) >> shiftY) * 4
      const targetX = (column >> shiftX) * 4
      const targetY = (row >> shiftY) * 4
      const sourceX = targetX + (motionX >> (3 + shiftX))
      const sourceY = targetY + (motionY >> (3 + shiftY))
      const phaseX = shiftX === 0 ? 0 : motionX & 15
      const phaseY = shiftY === 0 ? 0 : motionY & 15
      const plane = this.#planes[planeIndex as 0 | 1 | 2]
      if (
        sourceX < 0 ||
        sourceY < 0 ||
        sourceX + width > plane.width ||
        sourceY + height > plane.height ||
        targetX + width > plane.width ||
        targetY + height > plane.height
      ) {
        throw invalidInput('AV1 intra-block-copy motion vector escapes its plane')
      }
      if (phaseX === 0 && phaseY === 0) {
        for (let localY = 0; localY < height; localY += 1) {
          const source = (sourceY + localY) * plane.stride + sourceX
          const target = (targetY + localY) * plane.stride + targetX
          plane.data.copyWithin(target, source, source + width)
        }
        continue
      }
      const inversePhaseX = 16 - phaseX
      const inversePhaseY = 16 - phaseY
      for (let localY = 0; localY < height; localY += 1) {
        const sourceRow = sourceY + localY
        const nextSourceRow = Math.min(plane.height - 1, sourceRow + 1)
        for (let localX = 0; localX < width; localX += 1) {
          const sourceColumn = sourceX + localX
          const nextSourceColumn = Math.min(plane.width - 1, sourceColumn + 1)
          const top =
            planeRead(plane, sourceRow * plane.stride + sourceColumn, 0) * inversePhaseX +
            planeRead(plane, sourceRow * plane.stride + nextSourceColumn, 0) * phaseX
          const bottom =
            planeRead(plane, nextSourceRow * plane.stride + sourceColumn, 0) * inversePhaseX +
            planeRead(plane, nextSourceRow * plane.stride + nextSourceColumn, 0) * phaseX
          planeWrite(
            plane,
            (targetY + localY) * plane.stride + targetX + localX,
            (top * inversePhaseY + bottom * phaseY + 128) >> 8,
          )
        }
      }
    }
  }

  #storeSkippedPlaneContexts(
    planeIndex: 0 | 1 | 2,
    startY: number,
    startX: number,
    height: number,
    width: number,
    transform: TransformShape,
  ): void {
    const rows = height >> 2
    const columns = width >> 2
    const startRow = startY >> 2
    const startColumn = startX >> 2
    for (let row = 0; row < rows; row += 1) {
      for (let column = 0; column < columns; column += 1) {
        const index = this.#planeContextIndex(planeIndex, startRow + row, startColumn + column)
        this.#levelContexts[planeIndex][index] = 0
        this.#dcContexts[planeIndex][index] = 0
        this.#reconstructedContexts[planeIndex][index] = 1
        this.#transformWidths[planeIndex][index] = transform.width
        this.#transformHeights[planeIndex][index] = transform.height
      }
    }
  }

  #readPaletteColors(
    plane: 0 | 1,
    sizeContext: number,
    row: number,
    column: number,
  ): PaletteColors {
    const sizeCdf = this.#paletteSizeCdfs[plane]?.[sizeContext]
    if (!sizeCdf) throw invalidInput('AV1 palette size context is invalid')
    const size = this.#symbols.readSymbol(sizeCdf) + 2
    if (size < 2 || size > 8) throw invalidInput(`Invalid AV1 palette size ${size}`)

    const cached = new Uint16Array(16)
    let cachedLength = 0
    const appendCached = (target: number): void => {
      const cachedSize = this.#paletteSizes[plane][target] ?? 0
      const source = this.#paletteColors[plane].subarray(target * 8, target * 8 + cachedSize)
      cached.set(source, cachedLength)
      cachedLength += source.length
    }
    if (row > this.#tile.miRowStart && ((row * 4) & 63) !== 0) {
      appendCached(column - this.#contextMiColumnStart)
    }
    if (column > this.#tile.miColumnStart) {
      appendCached(this.#paletteLeftIndex(row))
    }
    cached.subarray(0, cachedLength).sort()

    const colors = new Uint16Array(8)
    let colorCount = 0
    let previousCached = -1
    for (let index = 0; index < cachedLength && colorCount < size; index += 1) {
      const value = cached[index] ?? 0
      if (value === previousCached) continue
      previousCached = value
      if (this.#symbols.readBoolean() === 1) {
        colors[colorCount] = value
        colorCount += 1
      }
    }

    const maximum = 2 ** this.#sequence.bitDepth - 1
    if (colorCount < size) {
      let previous = this.#symbols.readLiteral(this.#sequence.bitDepth)
      colors[colorCount] = previous
      colorCount += 1
      if (colorCount < size) {
        let bits = this.#sequence.bitDepth - 3 + this.#symbols.readLiteral(2)
        const minimumDelta = plane === 0 ? 1 : 0
        while (colorCount < size) {
          previous = Math.min(maximum, previous + this.#symbols.readLiteral(bits) + minimumDelta)
          colors[colorCount] = previous
          colorCount += 1
          if (previous + minimumDelta >= maximum) {
            colors.fill(maximum, colorCount, size)
            colorCount = size
          } else {
            bits = Math.min(bits, 1 + Math.floor(Math.log2(maximum - previous - minimumDelta)))
          }
        }
      }
    }
    colors.subarray(0, size).sort()
    return { colors, size }
  }

  #readPaletteV(size: number): Uint16Array {
    const colors = new Uint16Array(8)
    const maximum = 2 ** this.#sequence.bitDepth - 1
    if (this.#symbols.readBoolean() === 1) {
      const bits = this.#sequence.bitDepth - 4 + this.#symbols.readLiteral(2)
      let previous = this.#symbols.readLiteral(this.#sequence.bitDepth)
      colors[0] = previous
      for (let index = 1; index < size; index += 1) {
        let delta = this.#symbols.readLiteral(bits)
        if (delta !== 0 && this.#symbols.readBoolean() === 1) delta = -delta
        previous = (previous + delta) & maximum
        colors[index] = previous
      }
    } else {
      for (let index = 0; index < size; index += 1) {
        colors[index] = this.#symbols.readLiteral(this.#sequence.bitDepth)
      }
    }
    return colors
  }

  #readPaletteIndices(
    plane: 0 | 1,
    size: number,
    width: number,
    height: number,
    visibleWidth: number,
    visibleHeight: number,
  ): Uint8Array {
    if (visibleWidth < 1 || visibleHeight < 1 || visibleWidth > width || visibleHeight > height) {
      throw invalidInput('AV1 palette visible dimensions are invalid')
    }
    const cdfs = this.#colorMapCdfs[plane]?.[size - 2]
    if (!cdfs) throw invalidInput('AV1 palette color-map context is invalid')
    const indices = new Uint8Array(width * height)
    indices[0] = this.#symbols.readNonSymmetric(size)
    const scores = new Uint8Array(8)
    const order = new Uint8Array(8)
    const contextLookup = [-1, -1, 0, -1, -1, 4, 3, 2, 1] as const
    for (let diagonal = 1; diagonal < visibleWidth + visibleHeight - 1; diagonal += 1) {
      const firstX = Math.min(diagonal, visibleWidth - 1)
      const lastX = Math.max(0, diagonal - visibleHeight + 1)
      for (let x = firstX; x >= lastX; x -= 1) {
        const y = diagonal - x
        scores.fill(0)
        for (let color = 0; color < size; color += 1) order[color] = color
        if (x > 0) {
          const left = indices[y * width + x - 1] ?? 0
          scores[left] = (scores[left] ?? 0) + 2
        }
        if (y > 0 && x > 0) {
          const topLeft = indices[(y - 1) * width + x - 1] ?? 0
          scores[topLeft] = (scores[topLeft] ?? 0) + 1
        }
        if (y > 0) {
          const top = indices[(y - 1) * width + x] ?? 0
          scores[top] = (scores[top] ?? 0) + 2
        }
        for (let index = 0; index < 3; index += 1) {
          let maximumIndex = index
          for (let candidate = index + 1; candidate < size; candidate += 1) {
            if ((scores[candidate] ?? 0) > (scores[maximumIndex] ?? 0)) {
              maximumIndex = candidate
            }
          }
          if (maximumIndex !== index) {
            const maximumScore = scores[maximumIndex] ?? 0
            const maximumColor = order[maximumIndex] ?? 0
            for (let target = maximumIndex; target > index; target -= 1) {
              scores[target] = scores[target - 1] ?? 0
              order[target] = order[target - 1] ?? 0
            }
            scores[index] = maximumScore
            order[index] = maximumColor
          }
        }
        const hash = (scores[0] ?? 0) + 2 * (scores[1] ?? 0) + 2 * (scores[2] ?? 0)
        const context = contextLookup[hash]
        const colorCdf = context === undefined || context < 0 ? undefined : cdfs[context]
        if (!colorCdf) throw invalidInput('AV1 palette color context hash is invalid')
        const symbol = this.#symbols.readSymbol(colorCdf)
        indices[y * width + x] = order[symbol] ?? 0
      }
    }
    for (let y = 0; y < visibleHeight; y += 1) {
      indices.fill(
        indices[y * width + visibleWidth - 1] ?? 0,
        y * width + visibleWidth,
        (y + 1) * width,
      )
    }
    for (let y = visibleHeight; y < height; y += 1) {
      indices.copyWithin(y * width, (visibleHeight - 1) * width, visibleHeight * width)
    }
    return indices
  }

  #paintPalette(
    planeIndex: 0 | 1 | 2,
    startX: number,
    startY: number,
    width: number,
    height: number,
    colors: Uint16Array,
    indices: Uint8Array,
  ): void {
    const plane = this.#planes[planeIndex]
    for (let y = 0; y < height && startY + y < plane.height; y += 1) {
      const sourceOffset = y * width
      const targetOffset = (startY + y) * plane.stride + startX
      for (let x = 0; x < width && startX + x < plane.width; x += 1) {
        planeWrite(plane, targetOffset + x, colors[indices[sourceOffset + x] ?? 0] ?? 0)
      }
    }
  }

  #paletteLeftIndex(row: number): number {
    return this.#contextMiColumns + (row % this.#superblockMi)
  }

  #storePaletteContexts(
    row: number,
    column: number,
    blockRows: number,
    blockColumns: number,
    yPalette: PalettePlane | undefined,
    uvPalette: PalettePlane | undefined,
  ): void {
    if (!this.#paletteSizes[0].length) return
    const start = column - this.#contextMiColumnStart
    const columns = Math.min(blockColumns, this.#contextMiColumns - start)
    const left = this.#paletteLeftIndex(row)
    for (let i = 0; i < columns + blockRows; i++) {
      const target = i < columns ? start + i : left + i - columns
      this.#paletteSizes[0][target] = yPalette?.size ?? 0
      this.#paletteSizes[1][target] = uvPalette?.size ?? 0
      if (yPalette) this.#paletteColors[0].set(yPalette.colors, target * 8)
      if (uvPalette) this.#paletteColors[1].set(uvPalette.colors, target * 8)
    }
  }

  #transformEdgeFlags(
    chunkX: number,
    chunkY: number,
    blockWidth: number,
    blockHeight: number,
    chunkWidth: number,
    chunkHeight: number,
    blockTopRight: boolean,
    blockBottomLeft: boolean,
  ): number {
    const topRight = chunkX + chunkWidth < blockWidth || (chunkY === 0 && blockTopRight)
    const bottomLeft = chunkX === 0 && (chunkY + chunkHeight < blockHeight || blockBottomLeft)
    return (topRight ? EDGE_LUMA_TOP_RIGHT : 0) | (bottomLeft ? EDGE_LUMA_BOTTOM_LEFT : 0)
  }

  #readCdefIndex(row: number, column: number, width: number, height: number, skip: boolean): void {
    if (skip || this.#frame.header.codedLossless || !this.#sequence.enableCdef) return
    const unitRow = (row >> 4) - this.#cdefRowStart
    const unitColumn = (column >> 4) - this.#cdefColumnStart
    const index = (unitRow * this.#cdefColumns + unitColumn) % this.#cdefIndices.length
    if (unitRow < 0 || unitColumn < 0 || (this.#cdefIndices[index] ?? 0) !== 0) return
    const cdefIndex = this.#symbols.readLiteral(this.#frame.header.cdefBits)
    const endRow = Math.min(this.#tile.miRowEnd, row + (height >> 2))
    const endColumn = Math.min(this.#tile.miColumnEnd, column + (width >> 2))
    for (let targetRow = row; targetRow < endRow; targetRow += 16) {
      for (let targetColumn = column; targetColumn < endColumn; targetColumn += 16) {
        let target =
          ((targetRow >> 4) - this.#cdefRowStart) * this.#cdefColumns +
          (targetColumn >> 4) -
          this.#cdefColumnStart
        target %= this.#cdefIndices.length
        if (target >= 0 && target < this.#cdefIndices.length) {
          this.#cdefIndices[target] = cdefIndex + 1
        }
      }
    }
  }

  #readAngleDelta(mode: number, width: number, height: number): number {
    if (width * height < 64 || mode < 1 || mode > 8) return 0
    const angleCdf = this.#angleDeltaCdfs[mode - 1]
    if (!angleCdf) throw invalidInput('AV1 angle-delta CDF is missing')
    return this.#symbols.readSymbol(angleCdf) - 3
  }

  #readCflAlphas(): readonly [number, number] {
    const signs = this.#symbols.readSymbol(this.#cflSignCdf)
    const signU = Math.floor((signs + 1) / 3)
    const signV = (signs + 1) % 3
    const readAlpha = (sign: number, otherSign: number): number => {
      if (sign === 0) return 0
      const context = (sign - 1) * 3 + otherSign
      const alphaCdf = this.#cflAlphaCdfs[context]
      if (!alphaCdf) throw invalidInput('AV1 chroma-from-luma alpha context is invalid')
      const magnitude = this.#symbols.readSymbol(alphaCdf) + 1
      return sign === 1 ? -magnitude : magnitude
    }
    return [readAlpha(signU, signV), readAlpha(signV, signU)]
  }

  #transformShape(
    row: number,
    column: number,
    blockWidth: number,
    blockHeight: number,
  ): TransformShape {
    if (Math.max(blockWidth, blockHeight) <= 4 || this.#frame.header.transformMode === '4x4') {
      return { width: 4, height: 4 }
    }
    let width = Math.min(blockWidth, 64) as TransformDimension
    let height = Math.min(blockHeight, 64) as TransformDimension
    if (this.#frame.header.transformMode !== 'select') return { width, height }
    const category = Math.max(width, height) as 8 | 16 | 32 | 64
    const aboveIndex =
      row > this.#tile.miRowStart ? this.#lumaContextIndex(row - 1, column) : undefined
    const leftIndex =
      column > this.#tile.miColumnStart ? this.#lumaContextIndex(row, column - 1) : undefined
    const above =
      aboveIndex === undefined
        ? 0
        : this.#intraFlags[aboveIndex] === 0
          ? (this.#blockWidths[aboveIndex] ?? 0)
          : (this.#transformWidths[0][aboveIndex] ?? 0)
    const left =
      leftIndex === undefined
        ? 0
        : this.#intraFlags[leftIndex] === 0
          ? (this.#blockHeights[leftIndex] ?? 0)
          : (this.#transformHeights[0][leftIndex] ?? 0)
    const context = Number(above >= width) + Number(left >= height)
    const key = category + context
    let transformDepthCdf = this.#transformDepthCdfs[key]
    if (!transformDepthCdf) {
      const defaults = transformDepthDefaults.get(category)?.[context]
      if (!defaults) throw invalidInput('AV1 transform-depth CDF is missing')
      transformDepthCdf = cdf(defaults)
      this.#transformDepthCdfs[key] = transformDepthCdf
    }
    const depth = this.#symbols.readSymbol(transformDepthCdf)
    for (let index = 0; index < depth; index += 1) {
      if (width === height) {
        width = Math.max(4, width >> 1) as TransformDimension
        height = Math.max(4, height >> 1) as TransformDimension
      } else if (width > height) width = Math.max(4, width >> 1) as TransformDimension
      else height = Math.max(4, height >> 1) as TransformDimension
    }
    return { width, height }
  }

  // A CfL luma block is at most 32x32. Directional prediction can
  // reach 64 samples along an edge; paired chroma may also use the
  // preceding four luma samples when a block dimension is four.
  #startCflEdge(x: number, y: number, width: number, height: number, palette: boolean): Plane {
    const luma = this.#planes[0]
    const stride = 68
    if (width > 32 || height > 32) throw invalidInput('AV1 CfL block exceeds 32 samples')
    this.#cflEdgeData ??= new Uint16Array(stride * stride)
    const data = this.#cflEdgeData
    const origin = (y - 4) * stride + x - 4
    const left = Math.max(0, x - 4)
    for (let row = Math.max(0, y - 4); row < y + 64; row++) {
      const end = row < y ? x + 64 : palette && row < y + height ? x + width : x
      const from = planeStorageOffset(luma, Math.min(luma.height - 1, row) * luma.stride)
      const to = row * stride - origin
      for (let col = left; col < end; col++)
        data[to + col] = luma.data[from + Math.min(luma.width - 1, col)] ?? 0
    }
    return {
      data,
      stride,
      origin,
      width: Math.max(x + width, luma.width),
      height: Math.max(y + height, luma.height),
    }
  }
  #finishCflEdge(x: number, y: number, width: number, height: number): void {
    const edge = this.#cflEdge
    if (!edge) return
    const luma = this.#planes[0]
    for (let row = y; row < y + height; row++) {
      const from = planeStorageOffset(edge, row * edge.stride + x)
      const to = planeStorageOffset(luma, row * luma.stride + x)
      for (let col = 0; col < width; col++) luma.data[to + col] = edge.data[from + col] ?? 0
    }
    this.#cflEdge = undefined
  }

  #decodePlane(
    planeIndex: 0 | 1 | 2,
    startY: number,
    startX: number,
    width: number,
    height: number,
    residualLargerThanTransform: boolean,
    transform: TransformShape,
    skip: boolean,
    mode: number,
    angleDelta: number,
    smoothEdge: boolean,
    chunkEdgeFlags: number,
    skipPrediction: boolean,
    filterMode?: number,
    cflAlpha = 0,
    cflAverage = 0,
    interTransform = false,
    interRow = 0,
    interColumn = 0,
  ): void {
    const plane = planeIndex === 0 && this.#cflEdge ? this.#cflEdge : this.#planes[planeIndex]
    const coefficientWidth = coefficientDimension(transform.width)
    const coefficientHeight = coefficientDimension(transform.height)
    const coefficientTransformSupported =
      coefficientWidth !== undefined && coefficientHeight !== undefined
    if (!skip && !coefficientTransformSupported) {
      throw unsupportedOperation(
        `AV1 ${transform.width}x${transform.height} coefficient transforms`,
      )
    }
    const sizeContext = transformSizeContext(transform.width, transform.height)
    const allZeroCdfs =
      sizeContext === 0
        ? this.#allZero4x4Cdfs
        : sizeContext === 1
          ? this.#allZero8x8Cdfs
          : sizeContext === 2
            ? this.#allZero16x16Cdfs
            : sizeContext === 3
              ? this.#allZero32x32Cdfs
              : this.#allZero64x64Cdfs
    const dcPrediction = filterMode === undefined && (mode === 0 || mode === 13)
    for (let y = 0; y < height; y += transform.height) {
      for (let x = 0; x < width; x += transform.width) {
        if (!skipPrediction) {
          if (dcPrediction) {
            this.#predictDc(
              planeIndex,
              startX + x,
              startY + y,
              transform.width,
              transform.height,
              cflAlpha,
              cflAverage,
            )
          } else {
            const topRightAvailable = !(
              (y > 0 || (chunkEdgeFlags & EDGE_LUMA_TOP_RIGHT) === 0) &&
              x + transform.width >= width
            )
            const bottomLeftAvailable = !(
              x > 0 ||
              ((chunkEdgeFlags & EDGE_LUMA_BOTTOM_LEFT) === 0 && y + transform.height >= height)
            )
            this.#predictIntra(
              planeIndex,
              plane,
              startX + x,
              startY + y,
              transform.width,
              transform.height,
              mode,
              angleDelta,
              smoothEdge,
              topRightAvailable,
              bottomLeftAvailable,
              filterMode,
            )
          }
        }
        const blockX = (startX + x) >> 2
        const blockY = (startY + y) >> 2
        const contextWidth = this.#planes[planeIndex].width >> 2
        const contextHeight = this.#planes[planeIndex].height >> 2
        const levelContexts = this.#levelContexts[planeIndex]
        const dcContexts = this.#dcContexts[planeIndex]
        const contextRows = transform.height >> 2
        const contextColumns = transform.width >> 2
        let aboveLevel = 0
        let leftLevel = 0
        let aboveCombined = 0
        let leftCombined = 0
        let dcSign = 0
        const contextTileTop = this.#tile.miRowStart >> (planeIndex === 0 ? 0 : this.#chromaShiftY)
        const contextTileLeft =
          this.#tile.miColumnStart >> (planeIndex === 0 ? 0 : this.#chromaShiftX)
        if (blockY > contextTileTop) {
          const aboveOffset = this.#planeContextIndex(planeIndex, blockY - 1, blockX)
          for (let contextX = 0; contextX < contextColumns; contextX += 1) {
            if (blockX + contextX >= contextWidth) break
            const level = levelContexts[aboveOffset + contextX] ?? 0
            const dc = dcContexts[aboveOffset + contextX] ?? 0
            aboveLevel = Math.max(aboveLevel, level)
            aboveCombined |= level | dc
            dcSign += dc === 1 ? -1 : dc === 2 ? 1 : 0
          }
        }
        if (blockX > contextTileLeft) {
          for (let contextY = 0; contextY < contextRows; contextY += 1) {
            if (blockY + contextY >= contextHeight) break
            const index = this.#planeContextIndex(planeIndex, blockY + contextY, blockX - 1)
            const level = levelContexts[index] ?? 0
            const dc = dcContexts[index] ?? 0
            leftLevel = Math.max(leftLevel, level)
            leftCombined |= level | dc
            dcSign += dc === 1 ? -1 : dc === 2 ? 1 : 0
          }
        }
        let zeroContext: number
        if (planeIndex === 0) {
          if (!residualLargerThanTransform) zeroContext = 0
          else if (aboveLevel === 0 && leftLevel === 0) zeroContext = 1
          else if (aboveLevel === 0 || leftLevel === 0) {
            zeroContext = 2 + Number(Math.max(aboveLevel, leftLevel) > 3)
          } else if (Math.max(aboveLevel, leftLevel) <= 3) zeroContext = 4
          else zeroContext = Math.min(aboveLevel, leftLevel) <= 3 ? 5 : 6
        } else {
          zeroContext =
            7 +
            Number(aboveCombined !== 0) +
            Number(leftCombined !== 0) +
            (residualLargerThanTransform ? 3 : 0)
        }
        const zeroCdf = allZeroCdfs[zeroContext]
        if (!zeroCdf) throw invalidInput('AV1 all-zero coefficient context is invalid')
        let levelContext = 0
        let dcCategory = 0
        const allZero = skip ? 1 : this.#symbols.readSymbol(zeroCdf)
        if (interTransform && planeIndex === 0 && allZero === 1) {
          this.#storeInterTransformType(startY + y, startX + x, transform, 0)
        }
        if (!skip && allZero !== 1) {
          if (!coefficientTransformSupported) {
            throw invalidInput('AV1 coefficient transform size is missing')
          }
          const txType = this.#readTransformType(
            planeIndex,
            transform,
            blockY,
            blockX,
            mode,
            filterMode,
            interTransform,
            interRow,
            interColumn,
          )
          const block = this.#coefficients.read(
            planeIndex,
            coefficientWidth,
            coefficientHeight,
            txType,
            dcSign < 0 ? 1 : dcSign > 0 ? 2 : 0,
            sizeContext,
            this.#coefficientScratch,
          )
          levelContext = block.levelContext
          dcCategory = block.dcCategory
          const blockLeft = startX + x
          const blockTop = startY + y
          const complete =
            blockLeft + coefficientWidth <= plane.width &&
            blockTop + coefficientHeight <= plane.height
          const residual = inverseTransform(
            block.coefficients,
            coefficientWidth,
            coefficientHeight,
            txType,
            planeIndex,
            this.#frame.header,
            this.#blockQuantizer,
            this.#sequence.bitDepth,
            block.activeRows,
            complete && !this.#cflEdge ? this.#clampedPlanes[planeIndex] : undefined,
            planeStorageOffset(plane, blockTop * plane.stride + blockLeft),
            plane.stride,
          )
          // All later rows are already zero. Only clear the prefix this transform used.
          this.#coefficientScratch.fill(0, 0, coefficientWidth * block.activeRows)
          if (residual) {
            const rows = Math.min(coefficientHeight, plane.height - blockTop)
            const columns = Math.min(coefficientWidth, plane.width - blockLeft)
            for (let row = 0; row < rows; row++) {
              const target = planeStorageOffset(plane, (blockTop + row) * plane.stride + blockLeft)
              for (let col = 0; col < columns; col++) {
                const value =
                  (plane.data[target + col] ?? 0) + (residual[row * coefficientWidth + col] ?? 0)
                plane.data[target + col] = Math.max(0, Math.min(this.#sampleMaximum, value))
              }
            }
          }
        }
        const endRow = Math.min(blockY + contextRows, contextHeight)
        const columns = Math.min(contextColumns, contextWidth - blockX)
        for (let row = blockY; row < endRow; row++) {
          const start = this.#planeContextIndex(planeIndex, row, blockX)
          for (let contextIndex = start; contextIndex < start + columns; contextIndex++) {
            levelContexts[contextIndex] = levelContext
            dcContexts[contextIndex] = dcCategory
            this.#reconstructedContexts[planeIndex][contextIndex] = 1
            this.#transformWidths[planeIndex][contextIndex] = transform.width
            this.#transformHeights[planeIndex][contextIndex] = transform.height
          }
        }
      }
    }
  }

  #readTransformType(
    planeIndex: 0 | 1 | 2,
    transform: TransformShape,
    blockY: number,
    blockX: number,
    mode: number,
    filterMode: number | undefined,
    interTransform: boolean,
    interRow: number,
    interColumn: number,
  ): number {
    if (this.#frame.header.codedLossless) return 0
    const transformCategory = Math.min(transform.width, transform.height)
    const transformMaximum = Math.max(transform.width, transform.height)
    let txType: number | undefined
    if (interTransform) {
      if (planeIndex === 0) {
        if (transformMaximum > 32) {
          txType = 0
        } else {
          const reduced = transformMaximum === 32 || this.#frame.header.reducedTransformSet
          const set = reduced ? 2 : transformCategory === 16 ? 1 : 0
          const size = Math.log2(transformCategory) - 2
          const txTypeCdf = this.#interTransformTypeCdfs[set]?.[size]
          if (!txTypeCdf) throw invalidInput('AV1 inter transform CDF is missing')
          const symbol = this.#symbols.readSymbol(txTypeCdf)
          txType = (set === 2 ? interTxTypesReduced : set === 1 ? interTxTypes16x16 : interTxTypes)[
            symbol
          ]
        }
        if (txType !== undefined) {
          this.#storeInterTransformType(blockY * 4, blockX * 4, transform, txType)
        }
      } else {
        // Shared chroma takes the type of the current luma block
        // when the chroma transform starts to its left or above.
        const lumaRow = Math.max(interRow, blockY << this.#chromaShiftY)
        const lumaColumn = Math.max(interColumn, blockX << this.#chromaShiftX)
        txType = this.#transformTypes[this.#lumaContextIndex(lumaRow, lumaColumn)] ?? 0
        if (
          transformMaximum > 32 ||
          ((transformMaximum === 32 || this.#frame.header.reducedTransformSet) &&
            txType !== 0 &&
            txType !== 9) ||
          (transformMaximum < 32 &&
            !this.#frame.header.reducedTransformSet &&
            transformCategory === 16 &&
            txType > 11)
        ) {
          txType = 0
        }
      }
    } else {
      if (transformMaximum >= 32) return 0
      if (planeIndex !== 0) {
        txType = modeToTransform[mode]
      } else {
        const intraDirection =
          filterMode === undefined ? mode : (filterModeToDirection[filterMode] ?? mode)
        const reducedTransformSet =
          this.#frame.header.reducedTransformSet || transformCategory === 16
        const txTypeKey =
          (Number(reducedTransformSet) * 32 + transformCategory) * 16 + intraDirection
        let txTypeCdf = this.#intraTxTypeCdfs[txTypeKey]
        if (!txTypeCdf) {
          const defaults = reducedTransformSet
            ? transformCategory === 16
              ? intraTxType16x16Defaults[intraDirection]
              : reducedIntraTxTypeDefault
            : transformCategory === 4
              ? intraTxTypeDefaults[intraDirection]
              : intraTxType8x8Defaults[intraDirection]
          if (!defaults) throw invalidInput('AV1 intra transform CDF is missing')
          txTypeCdf = cdf(defaults)
          this.#intraTxTypeCdfs[txTypeKey] = txTypeCdf
        }
        txType = (reducedTransformSet ? intraTxTypes16x16 : intraTxTypes)[
          this.#symbols.readSymbol(txTypeCdf)
        ]
      }
    }
    if (txType === undefined) throw invalidInput('AV1 transform type is invalid')
    return txType
  }

  #storeInterTransformType(
    startY: number,
    startX: number,
    transform: TransformShape,
    txType: number,
  ): void {
    const step = transform.width === 64 || transform.height === 64 ? 16 : 64
    for (let localY = 0; localY < transform.height; localY += step) {
      for (let localX = 0; localX < transform.width; localX += step) {
        const row = (startY + localY) >> 2
        const column = (startX + localX) >> 2
        if (row >= this.#miRows || column >= this.#miColumns) continue
        this.#transformTypes[this.#lumaContextIndex(row, column)] = txType
      }
    }
  }

  #readDeltaQuantizer(
    row: number,
    column: number,
    width: number,
    height: number,
    skip: boolean,
  ): void {
    if (!this.#frame.header.deltaQPresent) return
    const superblockSize = this.#sequence.use128x128Superblock ? 128 : 64
    const superblockMi = superblockSize >> 2
    if (((row | column) & (superblockMi - 1)) !== 0) return
    if (width === superblockSize && height === superblockSize && skip) return

    let delta = this.#symbols.readSymbol(this.#deltaQCdf)
    if (delta === 3) {
      const bits = 1 + this.#symbols.readLiteral(3)
      delta = this.#symbols.readLiteral(bits) + 1 + 2 ** bits
    }
    if (delta !== 0 && this.#symbols.readBoolean() === 1) delta = -delta
    delta *= 2 ** this.#frame.header.deltaQResolution
    this.#currentQuantizer = Math.max(1, Math.min(255, this.#currentQuantizer + delta))
  }

  #predictDc(
    planeIndex: 0 | 1 | 2,
    x: number,
    y: number,
    width: number,
    height: number,
    cflAlpha: number,
    cflAverage: number,
  ): void {
    const plane = planeIndex === 0 && this.#cflEdge ? this.#cflEdge : this.#planes[planeIndex]
    const shiftX = planeIndex === 0 ? 0 : this.#chromaShiftX
    const shiftY = planeIndex === 0 ? 0 : this.#chromaShiftY
    const haveAbove = y > (this.#tile.miRowStart * 4) >> shiftY
    const haveLeft = x > (this.#tile.miColumnStart * 4) >> shiftX
    const tileRight = Math.min(plane.width, (this.#tile.miColumnEnd * 4) >> shiftX)
    const tileBottom = Math.min(plane.height, (this.#tile.miRowEnd * 4) >> shiftY)
    const midpoint = this.#sampleMidpoint
    let sum = 0
    if (haveAbove) {
      const above = planeStorageOffset(plane, (y - 1) * plane.stride)
      for (let column = 0; column < width; column++) {
        sum += plane.data[above + Math.min(x + column, tileRight - 1)] ?? midpoint
      }
    }
    if (haveLeft) {
      for (let row = 0; row < height; row++) {
        const left = planeStorageOffset(plane, Math.min(y + row, tileBottom - 1) * plane.stride)
        sum += plane.data[left + x - 1] ?? midpoint
      }
    }
    const count = (haveAbove ? width : 0) + (haveLeft ? height : 0)
    const dc = count === 0 ? midpoint : Math.floor((sum + (count >> 1)) / count)
    const visibleWidth = Math.min(width, plane.width - x)
    const visibleHeight = Math.min(height, plane.height - y)
    if (cflAlpha !== 0) {
      for (let row = 0; row < visibleHeight; row++) {
        const target = planeStorageOffset(plane, (y + row) * plane.stride + x)
        for (let col = 0; col < visibleWidth; col++) {
          const difference = cflAlpha * ((this.#cflSamples[row * width + col] ?? 0) - cflAverage)
          // Round signed Q6 values to nearest, with ties away from zero.
          const delta = (difference + 32 + (difference >> 31)) >> 6
          plane.data[target + col] = Math.max(0, Math.min(this.#sampleMaximum, dc + delta))
        }
      }
      return
    }
    for (let row = 0; row < visibleHeight; row++) {
      const target = planeStorageOffset(plane, (y + row) * plane.stride + x)
      const end = target + visibleWidth
      if (visibleWidth >= 16) plane.data.fill(dc, target, end)
      else for (let offset = target; offset < end; offset++) plane.data[offset] = dc
    }
  }

  #predictIntra(
    planeIndex: 0 | 1 | 2,
    plane: Plane,
    x: number,
    y: number,
    width: number,
    height: number,
    mode: number,
    angleDelta: number,
    smoothEdge: boolean,
    topRightAvailable: boolean,
    bottomLeftAvailable: boolean,
    filterMode?: number,
  ): void {
    const planeShiftX = planeIndex === 0 ? 0 : this.#chromaShiftX
    const planeShiftY = planeIndex === 0 ? 0 : this.#chromaShiftY
    const tileLeft = (this.#tile.miColumnStart * 4) >> planeShiftX
    const tileTop = (this.#tile.miRowStart * 4) >> planeShiftY
    const tileRight = Math.min(plane.width, (this.#tile.miColumnEnd * 4) >> planeShiftX)
    const tileBottom = Math.min(plane.height, (this.#tile.miRowEnd * 4) >> planeShiftY)
    const haveAbove = y > tileTop
    const haveLeft = x > tileLeft
    const midpoint = this.#sampleMidpoint
    const lowerEdge = midpoint - 1
    const upperEdge = midpoint + 1
    if (filterMode !== undefined) {
      this.#predictFiltered(
        plane,
        x,
        y,
        width,
        height,
        filterMode,
        haveAbove,
        haveLeft,
        tileRight,
        tileBottom,
      )
      return
    }
    if (mode >= 9 && mode <= 11) {
      this.#predictSmooth(
        plane,
        x,
        y,
        width,
        height,
        mode,
        haveAbove,
        haveLeft,
        tileRight,
        tileBottom,
      )
      return
    }
    const angle = mode >= 1 && mode <= 8 ? (modeToAngle[mode] ?? 0) + angleDelta * 3 : 0
    if (angle === 90 || angle === 180) {
      // Axis-aligned predictions just repeat a row or its immediate left sample.
      const columns = Math.min(width, plane.width - x)
      const rows = Math.min(height, plane.height - y)
      const above = haveAbove ? planeStorageOffset(plane, (y - 1) * plane.stride + x) : 0
      const side = haveLeft ? planeStorageOffset(plane, y * plane.stride + x - 1) : 0
      const fallback =
        angle === 90
          ? haveLeft
            ? (plane.data[side] ?? lowerEdge)
            : lowerEdge
          : haveAbove
            ? (plane.data[above] ?? upperEdge)
            : upperEdge
      for (let row = 0; row < rows; row++) {
        const start = planeStorageOffset(plane, (y + row) * plane.stride + x)
        if (angle === 90 && haveAbove) {
          plane.data.copyWithin(start, above, above + columns)
        } else {
          const sample = angle === 180 && haveLeft ? (plane.data[start - 1] ?? fallback) : fallback
          plane.data.fill(sample, start, start + columns)
        }
      }
      return
    }
    const reconstructed = this.#reconstructedContexts[planeIndex]
    const superblockHeight = (this.#superblockMi * 4) >> (planeIndex === 0 ? 0 : this.#chromaShiftY)
    // A lower-left sample in the next superblock row aliases a previous row
    // in the context ring, but has not yet been reconstructed.
    const nextRow = (y & -superblockHeight) + superblockHeight
    const isReconstructed = (sampleX: number, sampleY: number): boolean => {
      if (
        sampleX < 0 ||
        sampleY < 0 ||
        sampleX >= plane.width ||
        sampleY >= plane.height ||
        sampleY >= nextRow
      ) {
        return false
      }
      return (
        (reconstructed[this.#planeContextIndex(planeIndex, sampleY >> 2, sampleX >> 2)] ?? 0) !== 0
      )
    }
    const edgeLength = width + height
    const extraEdgeLength = Math.min(width, height)
    const effectiveTopRight = topRightAvailable && x + width < tileRight
    const effectiveBottomLeft = bottomLeftAvailable && y + height < tileBottom
    const aboveAvailableLength = width + (effectiveTopRight ? extraEdgeLength : 0)
    const leftAvailableLength = height + (effectiveBottomLeft ? extraEdgeLength : 0)
    const directional = mode >= 1 && mode <= 8
    const aboveLength =
      directional && angle >= 180 ? 0 : directional && angle < 90 ? edgeLength : width
    const leftLength =
      directional && angle <= 90 ? 0 : directional && angle > 180 ? edgeLength : height
    const above = this.#above
    const left = this.#left
    let topLeft =
      haveAbove && haveLeft
        ? planeRead(plane, (y - 1) * plane.stride + x - 1, midpoint)
        : haveAbove
          ? planeRead(plane, (y - 1) * plane.stride + x, midpoint)
          : haveLeft
            ? planeRead(plane, y * plane.stride + x - 1, midpoint)
            : midpoint
    for (let index = 0; index < aboveLength; index += 1) {
      const aboveX = Math.min(x + index, tileRight - 1)
      above[index] =
        haveAbove &&
        (index < width ||
          (index < aboveAvailableLength && (planeIndex === 0 || isReconstructed(aboveX, y - 1))))
          ? planeRead(plane, (y - 1) * plane.stride + aboveX, midpoint)
          : index > 0
            ? (above[index - 1] ?? midpoint)
            : haveLeft
              ? planeRead(plane, y * plane.stride + x - 1, midpoint)
              : lowerEdge
    }
    for (let index = 0; index < leftLength; index += 1) {
      const leftY = Math.min(y + index, tileBottom - 1)
      left[index] =
        haveLeft &&
        (index < height ||
          (index < leftAvailableLength && (planeIndex === 0 || isReconstructed(x - 1, leftY))))
          ? planeRead(plane, leftY * plane.stride + x - 1, midpoint)
          : index > 0
            ? (left[index - 1] ?? midpoint)
            : haveAbove
              ? planeRead(plane, (y - 1) * plane.stride + x, midpoint)
              : upperEdge
    }
    let upsampleAbove = false
    let upsampleLeft = false
    if (directional && this.#sequence.enableIntraEdgeFilter) {
      if (angle > 90 && angle < 180 && width + height >= 24) {
        topLeft = ((left[0] ?? topLeft) * 5 + topLeft * 6 + (above[0] ?? topLeft) * 5 + 8) >> 4
      }
      const aboveStrength = intraEdgeStrength(width + height, angle - 90, smoothEdge)
      const aboveCount =
        Math.min(width, this.#planes[planeIndex].width - x) + (angle < 90 ? height : 0)
      if (aboveLength) filterIntraEdge(above, topLeft, aboveCount, aboveStrength)
      const leftStrength = intraEdgeStrength(width + height, angle - 180, smoothEdge)
      const leftCount =
        Math.min(height, this.#planes[planeIndex].height - y) + (angle > 180 ? width : 0)
      if (leftLength) filterIntraEdge(left, topLeft, leftCount, leftStrength)
      const upsampleLimit = smoothEdge ? 8 : 16
      const aboveDistance = Math.abs(angle - 90)
      const leftDistance = Math.abs(angle - 180)
      upsampleAbove =
        aboveLength > 0 &&
        aboveDistance > 0 &&
        aboveDistance < 40 &&
        width + height <= upsampleLimit
      upsampleLeft =
        leftLength > 0 && leftDistance > 0 && leftDistance < 40 && width + height <= upsampleLimit
    }
    if (directional) {
      this.#predictDirectional(
        plane,
        x,
        y,
        width,
        height,
        angle,
        topLeft,
        aboveLength,
        leftLength,
        upsampleAbove,
        upsampleLeft,
      )
      return
    }
    if (mode !== 12) throw invalidInput(`Invalid AV1 intra prediction mode ${mode}`)
    const visibleWidth = Math.min(width, plane.width - x)
    const visibleHeight = Math.min(height, plane.height - y)
    for (let row = 0; row < visibleHeight; row += 1) {
      const target = planeStorageOffset(plane, (y + row) * plane.stride + x)
      const side = left[row] ?? midpoint
      const distanceAbove = Math.abs(side - topLeft)
      for (let col = 0; col < visibleWidth; col += 1) {
        const top = above[col] ?? midpoint
        const distanceLeft = Math.abs(top - topLeft)
        const distanceCorner = Math.abs(top + side - 2 * topLeft)
        plane.data[target + col] =
          distanceLeft <= distanceAbove && distanceLeft <= distanceCorner
            ? side
            : distanceAbove <= distanceCorner
              ? top
              : topLeft
      }
    }
  }

  #predictSmooth(
    plane: Plane,
    x: number,
    y: number,
    width: number,
    height: number,
    mode: number,
    haveAbove: boolean,
    haveLeft: boolean,
    tileRight: number,
    tileBottom: number,
  ): void {
    const midpoint = this.#sampleMidpoint
    const lowerEdge = midpoint - 1
    const upperEdge = midpoint + 1
    const weightsX = smoothWeights.get(width)
    const weightsY = smoothWeights.get(height)
    if (!weightsX || !weightsY)
      throw unsupportedOperation(`Smooth AV1 prediction size ${width}x${height}`)
    const top = (y - 1) * plane.stride
    const side = x - 1
    const defaultTop = haveLeft ? planeRead(plane, y * plane.stride + side, midpoint) : lowerEdge
    const defaultLeft = haveAbove ? planeRead(plane, top + x, midpoint) : upperEdge
    const above = this.#above
    for (let col = 0; col < width; col += 1) {
      above[col] = haveAbove
        ? planeRead(plane, top + Math.min(x + col, tileRight - 1), midpoint)
        : defaultTop
    }
    const right = above[width - 1] ?? midpoint
    const bottom = haveLeft
      ? planeRead(plane, Math.min(y + height - 1, tileBottom - 1) * plane.stride + side, midpoint)
      : defaultLeft
    const visibleWidth = Math.min(width, plane.width - x)
    const visibleHeight = Math.min(height, plane.height - y)
    for (let row = 0; row < visibleHeight; row += 1) {
      const target = planeStorageOffset(plane, (y + row) * plane.stride + x)
      const left = haveLeft
        ? planeRead(plane, Math.min(y + row, tileBottom - 1) * plane.stride + side, midpoint)
        : defaultLeft
      const wy = weightsY[row] ?? 0
      // Factor out the constant right and bottom edges of each output row.
      const leftDelta = left - right
      if (mode === 9) {
        const bias = (256 - wy) * bottom + 256 * right + 256
        for (let col = 0; col < visibleWidth; col += 1) {
          plane.data[target + col] =
            (wy * (above[col] ?? midpoint) + (weightsX[col] ?? 0) * leftDelta + bias) >> 9
        }
      } else if (mode === 10) {
        const bias = (256 - wy) * bottom + 128
        for (let col = 0; col < visibleWidth; col += 1) {
          plane.data[target + col] = (wy * (above[col] ?? midpoint) + bias) >> 8
        }
      } else {
        const bias = 256 * right + 128
        for (let col = 0; col < visibleWidth; col += 1) {
          plane.data[target + col] = ((weightsX[col] ?? 0) * leftDelta + bias) >> 8
        }
      }
    }
  }

  #predictDirectional(
    plane: Plane,
    x: number,
    y: number,
    width: number,
    height: number,
    angle: number,
    topLeft: number,
    aboveLength: number,
    leftLength: number,
    upsampleAbove: boolean,
    upsampleLeft: boolean,
  ): void {
    const above = this.#above
    const left = this.#left
    const mixed = angle > 90 && angle < 180
    const dx = directionalDerivatives[mixed ? 180 - angle : angle] ?? 0
    const dy = directionalDerivatives[mixed ? angle - 90 : 270 - angle] ?? 0
    const aboveStep = upsampleAbove ? 2 : 1
    const leftStep = upsampleLeft ? 2 : 1
    const top = upsampleAbove ? this.#expandedAbove : above
    const side = upsampleLeft ? this.#expandedLeft : left
    if (upsampleAbove) upsampleIntraEdge(above, aboveLength, topLeft, this.#sampleMaximum, top)
    if (upsampleLeft) upsampleIntraEdge(left, leftLength, topLeft, this.#sampleMaximum, side)
    const lastTop = upsampleAbove ? aboveLength * 2 : aboveLength - 1
    const lastSide = upsampleLeft ? leftLength * 2 : leftLength - 1
    const visibleWidth = Math.min(width, plane.width - x)
    const visibleHeight = Math.min(height, plane.height - y)
    if (angle > 90) {
      const direction = mixed ? -dy : dy
      for (let column = 0; column < visibleWidth; column += 1) {
        const projected = (column + 1) * direction
        this.#leftPredictionBase[column] =
          (projected >> (upsampleLeft ? 5 : 6)) + (upsampleLeft ? 2 : 0)
        this.#leftPredictionWeight[column] = ((projected * leftStep) >> 1) & 31
      }
    }
    for (let row = 0; row < visibleHeight; row += 1) {
      const target = planeStorageOffset(plane, (y + row) * plane.stride + x)
      // In the middle angular zone, projections left of -1 use the left
      // edge. All later columns use the same fractional position on top.
      const distance = (row + 1) * dx
      const firstTop = mixed
        ? Math.min(visibleWidth, Math.max(0, Math.ceil(distance / 64) - 1))
        : angle > 180
          ? visibleWidth
          : 0
      for (let column = 0; column < firstTop; column += 1) {
        const idx = row * leftStep + (this.#leftPredictionBase[column] ?? 0)
        plane.data[target + column] = interpolateIntraEdge(
          side,
          lastSide,
          idx,
          this.#leftPredictionWeight[column] ?? 0,
          topLeft,
        )
      }
      const projected = mixed ? -distance : distance
      let idx =
        (projected >> (upsampleAbove ? 5 : 6)) + firstTop * aboveStep + (upsampleAbove ? 2 : 0)
      const weight = ((projected * aboveStep) >> 1) & 31
      for (let column = firstTop; column < visibleWidth; column += 1) {
        plane.data[target + column] = interpolateIntraEdge(top, lastTop, idx, weight, topLeft)
        idx += aboveStep
      }
    }
  }

  #prepareChromaFromLuma(
    x: number,
    y: number,
    width: number,
    height: number,
    lumaEndX: number,
    lumaEndY: number,
  ): number {
    const luma = this.#cflEdge ?? this.#planes[0]
    const samples = this.#cflSamples
    const sampleWidth = 1 << this.#chromaShiftX
    const sampleHeight = 1 << this.#chromaShiftY
    let sum = 0
    for (let row = 0; row < height; row += 1) {
      const lumaY = Math.min((y + row) << this.#chromaShiftY, lumaEndY - sampleHeight)
      const top = planeStorageOffset(luma, lumaY * luma.stride)
      const bottom = planeStorageOffset(luma, (lumaY + sampleHeight - 1) * luma.stride)
      for (let col = 0; col < width; col += 1) {
        const left = Math.min((x + col) << this.#chromaShiftX, lumaEndX - sampleWidth)
        const right = left + sampleWidth - 1
        // Repeated rows or columns give the same Q3 scale in 4:2:2 and 4:4:4.
        const value =
          2 *
          ((luma.data[top + left] ?? 0) +
            (luma.data[top + right] ?? 0) +
            (luma.data[bottom + left] ?? 0) +
            (luma.data[bottom + right] ?? 0))
        samples[row * width + col] = value
        sum += value
      }
    }
    return Math.floor((sum + (width * height) / 2) / (width * height))
  }

  #predictFiltered(
    plane: Plane,
    x: number,
    y: number,
    width: number,
    height: number,
    filterMode: number,
    haveAbove: boolean,
    haveLeft: boolean,
    tileRight: number,
    tileBottom: number,
  ): void {
    const taps = filterIntraPairTaps[filterMode]
    if (!taps) throw unsupportedOperation(`Unsupported AV1 filter-intra mode ${filterMode}`)
    const midpoint = this.#sampleMidpoint
    const lowerEdge = midpoint - 1
    const upperEdge = midpoint + 1
    const corner =
      haveAbove && haveLeft
        ? planeRead(plane, (y - 1) * plane.stride + x - 1, midpoint)
        : haveAbove
          ? planeRead(plane, (y - 1) * plane.stride + Math.min(x, plane.width - 1), midpoint)
          : haveLeft
            ? planeRead(plane, y * plane.stride + x - 1, midpoint)
            : midpoint
    const above = this.#above
    const left = this.#left
    const defaultAbove = haveLeft
      ? planeRead(plane, y * plane.stride + x - 1, lowerEdge)
      : lowerEdge
    const defaultLeft = haveAbove
      ? planeRead(plane, (y - 1) * plane.stride + x, upperEdge)
      : upperEdge
    for (let index = 0; index < width; index += 1) {
      above[index] = haveAbove
        ? planeRead(plane, (y - 1) * plane.stride + Math.min(x + index, tileRight - 1), lowerEdge)
        : defaultAbove
    }
    for (let index = 0; index < height; index += 1) {
      left[index] = haveLeft
        ? planeRead(plane, Math.min(y + index, tileBottom - 1) * plane.stride + x - 1, upperEdge)
        : defaultLeft
    }
    const visibleWidth = Math.min(width, plane.width - x)
    const visibleHeight = Math.min(height, plane.height - y)
    for (let row = 0; row < visibleHeight; row += 2) {
      const firstTarget = planeStorageOffset(plane, (y + row) * plane.stride + x)
      const secondTarget = planeStorageOffset(plane, (y + row + 1) * plane.stride + x)
      const upperTarget =
        row === 0 ? 0 : planeStorageOffset(plane, (y + row - 1) * plane.stride + x)
      for (let column = 0; column < visibleWidth; column += 4) {
        const top = upperTarget + column
        const northwest =
          row === 0
            ? column === 0
              ? corner
              : (above[column - 1] ?? lowerEdge)
            : column === 0
              ? (left[row - 1] ?? upperEdge)
              : (plane.data[top - 1] ?? midpoint)
        const n0 = row === 0 ? (above[column] ?? lowerEdge) : (plane.data[top] ?? midpoint)
        const n1 = row === 0 ? (above[column + 1] ?? lowerEdge) : (plane.data[top + 1] ?? midpoint)
        const n2 = row === 0 ? (above[column + 2] ?? lowerEdge) : (plane.data[top + 2] ?? midpoint)
        const n3 = row === 0 ? (above[column + 3] ?? lowerEdge) : (plane.data[top + 3] ?? midpoint)
        const w0 =
          column === 0
            ? (left[row] ?? upperEdge)
            : (plane.data[firstTarget + column - 1] ?? midpoint)
        const w1 =
          column === 0
            ? (left[row + 1] ?? upperEdge)
            : (plane.data[secondTarget + column - 1] ?? midpoint)
        const count = Math.min(4, visibleWidth - column)
        for (let localX = 0; localX < count; localX += 1) {
          const offset = localX * 7
          const packed =
            filterIntraPairBias +
            8 +
            8 * filterIntraRowPair +
            (taps[offset] ?? 0) * northwest +
            (taps[offset + 1] ?? 0) * n0 +
            (taps[offset + 2] ?? 0) * n1 +
            (taps[offset + 3] ?? 0) * n2 +
            (taps[offset + 4] ?? 0) * n3 +
            (taps[offset + 5] ?? 0) * w0 +
            (taps[offset + 6] ?? 0) * w1
          const first = ((packed & (filterIntraRowPair - 1)) - filterIntraPairBias) >> 4
          plane.data[firstTarget + column + localX] = Math.max(
            0,
            Math.min(this.#sampleMaximum, first),
          )
          if (row + 1 < visibleHeight) {
            const second = Math.floor(packed / (16 * filterIntraRowPair))
            plane.data[secondTarget + column + localX] = Math.max(
              0,
              Math.min(this.#sampleMaximum, second),
            )
          }
        }
      }
    }
  }
}

export const validateRestrictedAv1Intra = (sequence: Av1SequenceHeader, frame: Av1Frame): void => {
  if (!frame.tiles.length) throw invalidInput('AV1 frame has no tiles')
  const supportedChroma = sequence.monochrome
    ? sequence.chromaSubsampling === '400' && (sequence.profile === 0 || sequence.profile === 2)
    : (sequence.chromaSubsampling === '420' &&
        (sequence.profile === 0 || (sequence.bitDepth === 12 && sequence.profile === 2))) ||
      (sequence.chromaSubsampling === '444' &&
        (sequence.profile === 1 || (sequence.bitDepth === 12 && sequence.profile === 2))) ||
      (sequence.chromaSubsampling === '422' && sequence.profile === 2)
  if (!supportedChroma) {
    throw unsupportedOperation('Unsupported AV1 bit-depth, profile, and chroma combination')
  }
  if (
    frame.header.frameWidth !== frame.header.upscaledWidth &&
    (sequence.bitDepth !== 8 || frame.tiles.length !== 1 || frame.header.allowIntrabc)
  ) {
    throw unsupportedOperation(
      'Restricted AV1 super-resolution supports one 8-bit intra tile without intra block copy',
    )
  }
  const segmentation = frame.header.segmentation
  if (segmentation.enabled) {
    for (let segment = 0; segment <= segmentation.lastActiveId; segment += 1) {
      for (let feature = 5; feature < segmentFeatureNames.length; feature += 1) {
        if (segmentation.featureEnabled[segment]?.[feature] !== true) continue
        throw unsupportedOperation(
          `Restricted intra-only AV1 segmentation does not support ${segmentFeatureNames[feature]} features`,
        )
      }
      const quantizer = Math.max(
        0,
        Math.min(
          255,
          frame.header.baseQuantizer +
            (segmentation.featureEnabled[segment]?.[0] === true
              ? (segmentation.featureData[segment]?.[0] ?? 0)
              : 0),
        ),
      )
      const segmentLossless =
        quantizer === 0 &&
        frame.header.deltaYDc === 0 &&
        frame.header.deltaUDc === 0 &&
        frame.header.deltaUAc === 0 &&
        frame.header.deltaVDc === 0 &&
        frame.header.deltaVAc === 0
      if (segmentLossless !== frame.header.codedLossless) {
        throw unsupportedOperation(
          'Restricted intra-only AV1 segmentation does not support mixed lossless and lossy segments',
        )
      }
    }
  }
  if (frame.header.deltaLfPresent) {
    throw unsupportedOperation('Phase B2 reconstruction does not support AV1 loop-filter deltas')
  }
}

interface ReconstructionPlanes {
  readonly chromaHeight: number
  readonly chromaShiftX: number
  readonly chromaShiftY: number
  readonly chromaStride: number
  readonly planes: [Plane, Plane, Plane]
  readonly yHeight: number
  readonly yStride: number
}

export const createReconstructionPlanes = (
  sequence: Av1SequenceHeader,
  frame: Av1Frame,
  storageLumaRows?: number,
): ReconstructionPlanes => {
  const miColumns = 2 * ((frame.header.frameWidth + 7) >> 3)
  const miRows = 2 * ((frame.header.frameHeight + 7) >> 3)
  const yStride = miColumns * 4
  const yHeight = miRows * 4
  const chromaShiftX = sequence.chromaSubsampling === '444' ? 0 : 1
  const chromaShiftY = sequence.chromaSubsampling === '420' ? 1 : 0
  const chromaStride = sequence.monochrome ? 0 : yStride >> chromaShiftX
  const chromaHeight = sequence.monochrome ? 0 : yHeight >> chromaShiftY
  const yStorageHeight =
    storageLumaRows === undefined ? yHeight : Math.min(yHeight, storageLumaRows)
  const chromaStorageHeight = sequence.monochrome
    ? 0
    : storageLumaRows === undefined
      ? chromaHeight
      : Math.min(chromaHeight, storageLumaRows >> chromaShiftY)
  const sampleBuffer = (length: number): Av1SampleArray =>
    sequence.bitDepth === 8 ? new Uint8Array(length) : new Uint16Array(length)
  const y: Plane = {
    data: sampleBuffer(yStride * yStorageHeight),
    width: yStride,
    height: yHeight,
    stride: yStride,
    ...(storageLumaRows === undefined ? {} : { storageHeight: yStorageHeight }),
  }
  const u: Plane = {
    data: sampleBuffer(chromaStride * chromaStorageHeight),
    width: chromaStride,
    height: chromaHeight,
    stride: chromaStride,
    ...(storageLumaRows === undefined ? {} : { storageHeight: chromaStorageHeight }),
  }
  const v: Plane = {
    data: sampleBuffer(chromaStride * chromaStorageHeight),
    width: chromaStride,
    height: chromaHeight,
    stride: chromaStride,
    ...(storageLumaRows === undefined ? {} : { storageHeight: chromaStorageHeight }),
  }
  return {
    chromaHeight,
    chromaShiftX,
    chromaShiftY,
    chromaStride,
    planes: [y, u, v],
    yHeight,
    yStride,
  }
}

export const createFramePostFilterState = (
  sequence: Av1SequenceHeader,
  frame: Av1Frame,
  reconstruction: ReconstructionPlanes,
  activeOnly = false,
): Av1PostFilterState => {
  const miColumns = reconstruction.yStride >> 2
  const miRows = reconstruction.yHeight >> 2
  const storageRows = reconstruction.planes[0].storageHeight
  const storedMiRows = storageRows === undefined ? miRows : storageRows >> 2
  const cdefColumns = Math.ceil(miColumns / 16)
  const cdef = !activeOnly || av1HasCdef(frame.header)
  const deblock = !activeOnly || av1HasLoopFilter(frame.header)
  const transformContextLength = (index: 0 | 1 | 2): number => {
    if (!deblock || (activeOnly && index > 0 && !frame.header.loopFilterLevels[index + 1])) return 0
    const shiftY = index === 0 ? 0 : reconstruction.chromaShiftY
    return (reconstruction.planes[index].width >> 2) * (storedMiRows >> shiftY)
  }
  return {
    bitDepth: sequence.bitDepth,
    contextMiColumns: miColumns,
    contextMiRows: storedMiRows,
    miColumns,
    miColumnStart: 0,
    miRows,
    miRowStart: 0,
    chromaShiftX: reconstruction.chromaShiftX,
    chromaShiftY: reconstruction.chromaShiftY,
    skips: new Uint8Array(cdef ? miColumns * storedMiRows : 0),
    segmentIds: new Uint8Array(
      deblock && frame.header.segmentation.enabled ? miColumns * storedMiRows : 0,
    ),
    transformWidths: [
      new Uint8Array(transformContextLength(0)),
      new Uint8Array(transformContextLength(1)),
      new Uint8Array(transformContextLength(2)),
    ],
    transformHeights: [
      new Uint8Array(transformContextLength(0)),
      new Uint8Array(transformContextLength(1)),
      new Uint8Array(transformContextLength(2)),
    ],
    cdefColumns,
    cdefIndices: new Uint16Array(cdef ? cdefColumns * Math.ceil(storedMiRows / 16) : 0),
    restoration: [
      createRestorationPlaneState(
        frame,
        0,
        reconstruction.chromaShiftX,
        reconstruction.chromaShiftY,
        storageRows,
      ),
      createRestorationPlaneState(
        frame,
        1,
        reconstruction.chromaShiftX,
        reconstruction.chromaShiftY,
        storageRows,
      ),
      createRestorationPlaneState(
        frame,
        2,
        reconstruction.chromaShiftX,
        reconstruction.chromaShiftY,
        storageRows,
      ),
    ],
  }
}

// Copy only the maps needed after entropy decoding, before the ring wraps.
// Superblock-aligned tile rows never straddle the end of a context ring.
const copyFilterRows = (
  source: Uint8Array | Uint16Array,
  target: Uint8Array | Uint16Array,
  row: number,
  targetRow: number,
  rows: number,
  tileTop: number,
  left: number,
  width: number,
  stride: number,
): void => {
  if (!target.length) return
  let from = ((row - tileTop) * width) % source.length
  let to = targetRow * stride + left
  if (width === stride) {
    target.set(source.subarray(from, from + width * rows), to)
    return
  }
  for (let i = 0; i < rows; i++) {
    target.set(source.subarray(from, from + width), to)
    from += width
    to += stride
  }
}

const mergeTileFilterRows = (
  target: Av1PostFilterState,
  source: Av1PostFilterState,
  row: number,
  rows: number,
  targetRow = row,
): void => {
  const {
    miRowStart: top,
    miColumnStart: left,
    contextMiColumns: width,
    miColumns: stride,
  } = source
  copyFilterRows(source.skips, target.skips, row, targetRow, rows, top, left, width, stride)
  copyFilterRows(
    source.segmentIds,
    target.segmentIds,
    row,
    targetRow,
    rows,
    top,
    left,
    width,
    stride,
  )
  for (const p of [0, 1, 2] as const) {
    const sx = p === 0 ? 0 : source.chromaShiftX
    const sy = p === 0 ? 0 : source.chromaShiftY
    for (const field of ['transformWidths', 'transformHeights'] as const) {
      copyFilterRows(
        source[field][p],
        target[field][p],
        row >> sy,
        targetRow >> sy,
        rows >> sy,
        top >> sy,
        left >> sx,
        width >> sx,
        stride >> sx,
      )
    }
  }
  copyFilterRows(
    source.cdefIndices,
    target.cdefIndices,
    row >> 4,
    targetRow >> 4,
    Math.ceil(rows / 16),
    top >> 4,
    left >> 4,
    source.cdefColumns,
    target.cdefColumns,
  )
}

const upscaleReconstructionPlanes = (
  planes: readonly [Plane, Plane, Plane],
  sequence: Av1SequenceHeader,
  frame: Av1Frame,
  reconstruction: ReconstructionPlanes,
): [Plane, Plane, Plane] => [
  upscaleAv1Plane(
    planes[0],
    frame.header.frameWidth,
    frame.header.upscaledWidth,
    frame.header.frameHeight,
    2 ** sequence.bitDepth - 1,
  ),
  sequence.monochrome
    ? planes[1]
    : upscaleAv1Plane(
        planes[1],
        Math.ceil(frame.header.frameWidth / 2 ** reconstruction.chromaShiftX),
        Math.ceil(frame.header.upscaledWidth / 2 ** reconstruction.chromaShiftX),
        Math.ceil(frame.header.frameHeight / 2 ** reconstruction.chromaShiftY),
        2 ** sequence.bitDepth - 1,
      ),
  sequence.monochrome
    ? planes[2]
    : upscaleAv1Plane(
        planes[2],
        Math.ceil(frame.header.frameWidth / 2 ** reconstruction.chromaShiftX),
        Math.ceil(frame.header.upscaledWidth / 2 ** reconstruction.chromaShiftX),
        Math.ceil(frame.header.frameHeight / 2 ** reconstruction.chromaShiftY),
        2 ** sequence.bitDepth - 1,
      ),
]

const upscaleRestorationBoundaries = (
  planes: readonly [Av1FilterPlane, Av1FilterPlane, Av1FilterPlane],
  sequence: Av1SequenceHeader,
  frame: Av1Frame,
  reconstruction: ReconstructionPlanes,
): [Av1FilterPlane, Av1FilterPlane, Av1FilterPlane] => {
  const sampleMaximum = 2 ** sequence.bitDepth - 1
  const chromaSourceWidth = Math.ceil(frame.header.frameWidth / 2 ** reconstruction.chromaShiftX)
  const chromaTargetWidth = Math.ceil(frame.header.upscaledWidth / 2 ** reconstruction.chromaShiftX)
  return [
    upscaleAv1BoundaryPlane(
      planes[0],
      frame.header.frameWidth,
      frame.header.upscaledWidth,
      sampleMaximum,
    ),
    sequence.monochrome
      ? planes[1]
      : upscaleAv1BoundaryPlane(planes[1], chromaSourceWidth, chromaTargetWidth, sampleMaximum),
    sequence.monochrome
      ? planes[2]
      : upscaleAv1BoundaryPlane(planes[2], chromaSourceWidth, chromaTargetWidth, sampleMaximum),
  ]
}

const copyPlaneRows = (plane: Plane, startY: number, rows: number): Av1SampleArray => {
  const output =
    plane.data instanceof Uint8Array
      ? new Uint8Array(plane.stride * rows)
      : new Uint16Array(plane.stride * rows)
  for (let row = 0; row < rows; row += 1) {
    const sourceOffset = planeStorageOffset(plane, (startY + row) * plane.stride)
    output.set(plane.data.subarray(sourceOffset, sourceOffset + plane.stride), row * plane.stride)
  }
  return output
}

export interface Av1DecodedRowBand {
  readonly frame: Av1DecodedFrame
  readonly frameY: number
  readonly height: number
  readonly y: number
}

export const supportsRestrictedAv1IntraRows = (frame: Av1Frame): boolean => {
  return (
    frame.tiles.length === 1 &&
    frame.header.inter === undefined &&
    frame.header.filmGrain === undefined &&
    !frame.header.allowIntrabc &&
    !av1HasLoopFilter(frame.header) &&
    !av1HasCdef(frame.header) &&
    frame.header.restorationTypes.every((value) => value === 0)
  )
}

// The tile reader holds two superblock rows even when the reconstruction
// planes must stay resident for a later filter pass.
const tileContextBytes = (
  sequence: Av1SequenceHeader,
  frame: Av1Frame,
  concurrent = false,
): number => {
  const sbMi = sequence.use128x128Superblock ? 32 : 16
  const shiftX = sequence.chromaSubsampling === '444' ? 0 : 1
  const shiftY = sequence.chromaSubsampling === '420' ? 1 : 0
  const { allowIntrabc, allowScreenContentTools, inter, segmentation } = frame.header
  let maximum = 0
  let rowBytes = 0
  for (const tile of frame.tiles) {
    const width = tile.miColumnEnd - tile.miColumnStart
    const rows = Math.min(tile.miRowEnd - tile.miRowStart, 2 * sbMi)
    const luma = width * rows
    const chroma = sequence.monochrome ? 0 : (width >> shiftX) * (rows >> shiftY)
    // Luma dimensions, skip, mode, intra flag and optional segment, motion and transform type.
    const blockBytes =
      luma *
        (5 +
          Number(segmentation.enabled) +
          (allowIntrabc ? 8 : 0) +
          Number(allowIntrabc || !!inter)) +
      chroma
    // Two transform extents, level, DC and reconstructed flags per plane.
    const coefficients = 5 * (luma + 2 * chroma)
    const palette = allowScreenContentTools ? 2 * (1 + 8 * 2) * (width + sbMi) : 0
    const cdef = 2 * Math.ceil(width / 16) * Math.ceil(rows / 16)
    const bytes = blockBytes + coefficients + palette + cdef
    if (!concurrent || tile.miColumnStart === 0) rowBytes = 0
    rowBytes += bytes
    maximum = Math.max(maximum, rowBytes)
  }
  // Account for one live entropy reader and transform scratch per tile column,
  // including at most one 68x68 Uint16 CfL window per active tile reader.
  const extraReaders = concurrent ? frame.header.tileColumns - 1 : 0
  return maximum + 2 * 1_024 * 1_024 + extraReaders * 256 * 1_024
}

const restorationMapBytes = (
  frame: Av1Frame,
  shiftX: number,
  shiftY: number,
  storageRows?: number,
): number => {
  let units = 0
  for (let plane = 0; plane < 3; plane++) {
    units += restorationLayout(frame, plane, shiftX, shiftY, storageRows).units
  }
  return 12 * units // type, six Wiener coefficients, SGR set and two signed 16-bit weights
}

export const estimateRestrictedAv1RowWorkingBytes = (
  sequence: Av1SequenceHeader,
  frame: Av1Frame,
  outputBytesPerPixel = 4,
): number => {
  const miColumns = 2 * ((frame.header.frameWidth + 7) >> 3)
  const miRows = 2 * ((frame.header.frameHeight + 7) >> 3)
  const yStride = miColumns * 4
  const yHeight = miRows * 4
  const chromaShiftX = sequence.chromaSubsampling === '444' ? 0 : 1
  const chromaShiftY = sequence.chromaSubsampling === '420' ? 1 : 0
  const chromaStride = sequence.monochrome ? 0 : yStride >> chromaShiftX
  const chromaHeight = sequence.monochrome ? 0 : yHeight >> chromaShiftY
  const superblockRows = sequence.use128x128Superblock ? 128 : 64
  const ringRows = Math.min(yHeight, superblockRows * 2 + 8)
  const chromaRingRows = sequence.monochrome ? 0 : Math.min(chromaHeight, ringRows >> chromaShiftY)
  const sampleBytes = sequence.bitDepth === 8 ? 1 : 2
  const reconstructionBytes = (yStride * ringRows + 2 * chromaStride * chromaRingRows) * sampleBytes
  const bandRows = Math.min(superblockRows + 7, frame.header.frameHeight)
  const bandChromaRows = sequence.monochrome
    ? 0
    : Math.min(chromaHeight, Math.ceil(bandRows / 2 ** chromaShiftY) + chromaShiftY)
  const targetYStride =
    frame.header.frameWidth === frame.header.upscaledWidth ? yStride : frame.header.upscaledWidth
  const targetChromaStride = sequence.monochrome
    ? 0
    : frame.header.frameWidth === frame.header.upscaledWidth
      ? chromaStride
      : Math.ceil(frame.header.upscaledWidth / 2 ** chromaShiftX)
  const finalizedBandBytes =
    (targetYStride * bandRows + 2 * targetChromaStride * bandChromaRows) * sampleBytes
  const rgbaBlockBytes =
    frame.header.upscaledWidth * Math.min(32, frame.header.frameHeight) * outputBytesPerPixel
  return (
    reconstructionBytes +
    finalizedBandBytes +
    tileContextBytes(sequence, frame) +
    restorationMapBytes(frame, chromaShiftX, chromaShiftY, 2 * superblockRows) +
    rgbaBlockBytes
  )
}

export const estimateRestrictedAv1WorkingBytes = (
  sequence: Av1SequenceHeader,
  frame: Av1Frame,
  accelerated = false,
  outputBytesPerPixel = 4,
): number =>
  estimateIntraWorkingBytes(
    sequence,
    frame,
    accelerated ? 'accelerated' : 'frame',
    outputBytesPerPixel,
  )

export const estimateAv1FilteredRowWorkingBytes = (
  sequence: Av1SequenceHeader,
  frame: Av1Frame,
  outputBytesPerPixel = 4,
): number => estimateIntraWorkingBytes(sequence, frame, 'filteredRows', outputBytesPerPixel)

const estimateIntraWorkingBytes = (
  sequence: Av1SequenceHeader,
  frame: Av1Frame,
  mode: 'frame' | 'accelerated' | 'filteredRows',
  outputBytesPerPixel: number,
): number => {
  const accelerated = mode === 'accelerated'
  const sliding = mode === 'filteredRows'
  const miColumns = 2 * ((frame.header.frameWidth + 7) >> 3)
  const miRows = sliding ? 32 : 2 * ((frame.header.frameHeight + 7) >> 3)
  const yStride = miColumns * 4
  const yHeight = miRows * 4
  const chromaShiftX = sequence.chromaSubsampling === '444' ? 0 : 1
  const chromaShiftY = sequence.chromaSubsampling === '420' ? 1 : 0
  const chromaStride = sequence.monochrome ? 0 : yStride >> chromaShiftX
  const chromaHeight = sequence.monochrome ? 0 : yHeight >> chromaShiftY
  const sampleBytes = sequence.bitDepth === 8 ? 1 : 2
  const reconstructionBytes = (yStride * yHeight + 2 * chromaStride * chromaHeight) * sampleBytes
  const deblock = accelerated || av1HasLoopFilter(frame.header)
  const cdef = accelerated || av1HasCdef(frame.header)
  let framePostFilterContextBytes = restorationMapBytes(
    frame,
    chromaShiftX,
    chromaShiftY,
    sliding ? yHeight : undefined,
  )
  if (cdef) {
    framePostFilterContextBytes +=
      miColumns * miRows + 2 * Math.ceil(miColumns / 16) * Math.ceil(miRows / 16)
  }
  if (deblock) {
    framePostFilterContextBytes +=
      miColumns * miRows * (2 + Number(frame.header.segmentation.enabled))
    for (let p = 1; p <= 2; p++) {
      if (accelerated || frame.header.loopFilterLevels[p + 1]) {
        framePostFilterContextBytes += 2 * (chromaStride >> 2) * (chromaHeight >> 2)
      }
    }
  }
  const cdefBandBytes = estimateCdefWorkingBytes(
    frame.header,
    yStride,
    chromaStride,
    chromaShiftY,
    sampleBytes,
  )
  const rgbaBlockBytes =
    frame.header.upscaledWidth * Math.min(32, frame.header.frameHeight) * outputBytesPerPixel
  const baseBytes =
    tileContextBytes(sequence, frame, sliding) +
    framePostFilterContextBytes +
    cdefBandBytes +
    rgbaBlockBytes
  if (sliding) {
    // Prediction stores two superblock rows. Each active filter stores
    // two 64-line strips, even for streams using 128-line superblocks.
    const prediction = sequence.use128x128Superblock ? 2 : 1
    const filters = 1 + Number(cdef) + Number(frame.header.restorationTypes.some(Boolean))
    return baseBytes + (prediction + filters) * reconstructionBytes
  }
  const boundaryRows = 4 * Math.floor((frame.header.frameHeight + 7) / 64)
  let restorationBoundaryBytes = 0
  for (let p = 0; p < 3; p++) {
    if (!frame.header.restorationTypes[p]) continue
    const width = p === 0 ? yStride : chromaStride
    const height = p === 0 ? yHeight : chromaHeight
    const shiftY = p === 0 ? 0 : chromaShiftY
    const outputWidth =
      frame.header.frameWidth === frame.header.upscaledWidth
        ? width
        : Math.ceil(frame.header.upscaledWidth / (p === 0 ? 1 : 1 << chromaShiftX))
    // Three delayed output bands plus both boundary sets when upscaling.
    const bandHeight = (sampleBytes === 1 ? 8 : 4) >> shiftY
    restorationBoundaryBytes += 3 * outputWidth * bandHeight * sampleBytes
    if (boundaryRows > 0) {
      const stride =
        frame.header.frameWidth === frame.header.upscaledWidth ? width : width + outputWidth
      restorationBoundaryBytes += stride * boundaryRows * sampleBytes + 4 * height
    }
  }
  const upscaledPlaneBytes =
    frame.header.frameWidth === frame.header.upscaledWidth
      ? 0
      : (frame.header.upscaledWidth * frame.header.frameHeight +
          (sequence.monochrome
            ? 0
            : 2 *
              Math.ceil(frame.header.upscaledWidth / 2 ** chromaShiftX) *
              Math.ceil(frame.header.frameHeight / 2 ** chromaShiftY))) *
        sampleBytes
  const filmGrainBytes =
    frame.header.filmGrain === undefined
      ? 0
      : estimateAv1FilmGrainWorkingBytes(frame.header.upscaledWidth, sequence)
  return (
    baseBytes + reconstructionBytes + upscaledPlaneBytes + restorationBoundaryBytes + filmGrainBytes
  )
}

// Color and alpha advance in lockstep, including a filter-free alpha
// plane paired with filtered color. The raw prediction rings can use
// different superblock sizes, but both publish the same 64-line strips.
export const supportsAv1FilteredRows = (sequence: Av1SequenceHeader, frame: Av1Frame): boolean => {
  const h = frame.header
  const sb = sequence.use128x128Superblock ? 128 : 64
  return (
    h.frameHeight > 2 * sb &&
    !h.inter &&
    !h.filmGrain &&
    !h.allowIntrabc &&
    h.frameWidth === h.upscaledWidth
  )
}

export function* decodeAv1FilteredRows(sequence: Av1SequenceHeader, frame: Av1Frame) {
  validateRestrictedAv1Intra(sequence, frame)
  if (!supportsAv1FilteredRows(sequence, frame))
    throw unsupportedOperation('Unsupported AV1 filtered row input')
  const h = frame.header
  const sb = sequence.use128x128Superblock ? 128 : 64
  const raw = createReconstructionPlanes(sequence, frame, 2 * sb)
  const filtered = createReconstructionPlanes(sequence, frame, 128)
  const state = createFramePostFilterState(sequence, frame, filtered, true)
  const windows = [
    state.cdefIndices,
    state.skips,
    state.segmentIds,
    ...state.transformWidths,
    ...state.transformHeights,
  ]
  const deblocked = filtered.planes
  const filterCdef = av1HasCdef(h) ? createAv1CdefRowFilter(h, sequence.bitDepth) : undefined
  const cdef = filterCdef ? createReconstructionPlanes(sequence, frame, 128).planes : deblocked
  const header = { ...h }
  const restore = h.restorationTypes.some(Boolean)
    ? createAv1RestorationBandFilter(deblocked, cdef, header, state, 32)
    : undefined
  const output = restore ? createReconstructionPlanes(sequence, frame, 128).planes : cdef
  for (const plane of deblocked) windows.push(plane.data)
  if (filterCdef) for (const plane of cdef) windows.push(plane.data)
  if (restore) for (const plane of output) windows.push(plane.data)
  const { chromaShiftX, chromaShiftY } = raw
  const decoded = {
    width: h.frameWidth,
    height: h.frameHeight,
    chromaWidth: sequence.monochrome ? 0 : Math.ceil(h.frameWidth / (1 << chromaShiftX)),
    chromaHeight: sequence.monochrome ? 0 : Math.ceil(h.frameHeight / (1 << chromaShiftY)),
    yStride: raw.yStride,
    chromaStride: raw.chromaStride,
    y: output[0].data,
    u: output[1].data,
    v: output[2].data,
  }
  for (let first = 0; first < frame.tiles.length; first += h.tileColumns) {
    const tiles = frame.tiles.slice(first, first + h.tileColumns).map((tile, i) => {
      const decoder = new RestrictedIntraTileDecoder(
        sequence,
        frame,
        raw.planes,
        first + i,
        true,
        state.restoration,
      )
      return { tile, decoder, maps: decoder.postFilterState() }
    })
    const tile = tiles[0]?.tile
    if (!tile) throw invalidInput('AV1 tile row is missing')
    // A strip spans 16 rows of 4x4 blocks. Process both halves of a
    // 128-line superblock from the same unmodified reconstruction.
    for (let row = tile.miRowStart; row < tile.miRowEnd; row += 16) {
      const y = row * 4
      const start = y === 0 ? 0 : 64
      const origin = y - start
      const rows = Math.min(16, tile.miRowEnd - row)
      const end = start + 4 * rows
      const last = y + 64 >= h.frameHeight
      if (origin) {
        for (const window of windows) window.copyWithin(0, window.length / 2)
      }
      for (const reader of tiles) {
        if (y % sb === 0) reader.decoder.decodeSuperblockRow(row, sb)
        mergeTileFilterRows(state, reader.maps, row, rows, start >> 2)
        if (row + rows === tile.miRowEnd) reader.decoder.finishTile()
      }
      for (const p of [0, 1, 2] as const) {
        const shift = p ? chromaShiftY : 0
        const { data, stride } = raw.planes[p]
        const offset = ((y % (2 * sb)) >> shift) * stride
        const length = ((end - start) >> shift) * stride
        deblocked[p].data.set(data.subarray(offset, offset + length), (start >> shift) * stride)
      }
      const local = { ...state, miRows: end >> 2 }
      header.frameHeight = h.frameHeight - origin
      applyAv1LoopFilter(deblocked, header, local, start >> 2)
      // An edge at the next superblock can modify six rows. CDEF adds
      // two more samples on either side, up to four luma rows for 4:2:0.
      // Round up to complete 8-row CDEF blocks before publishing anything.
      const begin = start ? start - 16 : 0
      const cdefEnd = last ? end : end - 16
      if (filterCdef) {
        for (const p of [0, 1, 2] as const) {
          const shift = p ? chromaShiftY : 0
          const { data, stride } = deblocked[p]
          const offset = (begin >> shift) * stride
          cdef[p].data.set(data.subarray(offset, (cdefEnd >> shift) * stride), offset)
        }
        for (let y = begin; y < cdefEnd; y += 8) filterCdef(deblocked, cdef, local, y)
      }
      // Restoration needs up to three more chroma rows. Respect the -8
      // stripe phase and use absolute coordinates to select the unit row.
      const ready = last ? end : end - 24
      if (restore) {
        for (let line = start ? start - 24 : 0; line < ready; ) {
          const count = Math.min(ready - line, 32 - ((line + 8) % 32))
          const slice = (p: 0 | 1 | 2) => {
            const plane = output[p]
            const shift = p ? chromaShiftY : 0
            return {
              ...plane,
              data: plane.data.subarray(
                (line >> shift) * plane.stride,
                ((line + count) >> shift) * plane.stride,
              ),
            }
          }
          restore(line, [slice(0), slice(1), slice(2)], 0, h.frameWidth, count, origin)
          line += count
        }
      }
      // The last chroma sample needed by linear interpolation may belong
      // to the next pair. Keep the incomplete RGBA block in this window.
      yield {
        frame: { ...decoded, yOrigin: origin, chromaYOrigin: origin >> chromaShiftY },
        end: last ? h.frameHeight : origin + ready - 2,
      }
    }
  }
}

// Each call publishes one complete reconstructed superblock row into the
// existing plane storage. A new reader owns its own position in the tile.
export type Av1TileBands = (
  planes: readonly [Av1FilterPlane, Av1FilterPlane, Av1FilterPlane],
  state?: Av1PostFilterState,
) => ((y: number) => boolean) | undefined

function* acceleratedTileRows(
  sequence: Av1SequenceHeader,
  frame: Av1Frame,
  planes: readonly [Plane, Plane, Plane],
  bands: Av1TileBands,
): Generator<{ y: number; height: number }> {
  const next = bands(planes)
  let emitted = 0
  const height = frame.header.frameHeight
  const step = sequence.use128x128Superblock ? 128 : 64
  if (next) {
    for (let y = 0; y < height; y += step) {
      if (!next(y)) break
      // The color reader needs up to seven samples from the following band.
      if (y > 0) {
        const previous = emitted
        emitted = y
        yield { y: previous, height: step }
      }
      if (y + step >= height) {
        yield { y, height: height - y }
        return
      }
    }
  }
  // Reconstruct from the start into the same bounded ring. All previously
  // yielded bands have already been copied to their consumer's storage.
  const reference = new RestrictedIntraTileDecoder(sequence, frame, planes)
  for (const range of reference.decodeRows()) {
    if (range.y >= emitted) yield range
  }
}

// A failed optional filter pipeline can replay entropy into a rolling plane and
// recover the filter maps for each completed superblock row.
export const openAv1ReferenceTileRows = (sequence: Av1SequenceHeader, frame: Av1Frame) => {
  validateRestrictedAv1Intra(sequence, frame)
  const sb = sequence.use128x128Superblock ? 128 : 64
  const { planes } = createReconstructionPlanes(sequence, frame, 4 * sb)
  const decoder = new RestrictedIntraTileDecoder(sequence, frame, planes, 0, true)
  return { planes, state: decoder.postFilterState(), rows: decoder.decodeRows() }
}

export function* decodeRestrictedAv1IntraRows(
  sequence: Av1SequenceHeader,
  frame: Av1Frame,
  tileBands?: Av1TileBands,
): Generator<Av1DecodedRowBand> {
  validateRestrictedAv1Intra(sequence, frame)
  if (!supportsRestrictedAv1IntraRows(frame)) {
    throw unsupportedOperation(
      'Bounded AV1 row reconstruction requires intra-only filter-free input',
    )
  }
  const superblockRows = sequence.use128x128Superblock ? 128 : 64
  const reconstruction = createReconstructionPlanes(sequence, frame, superblockRows * 2 + 8)
  const rows = tileBands
    ? acceleratedTileRows(sequence, frame, reconstruction.planes, tileBands)
    : new RestrictedIntraTileDecoder(sequence, frame, reconstruction.planes).decodeRows()
  const superres = frame.header.frameWidth !== frame.header.upscaledWidth
  const sampleMaximum = 2 ** sequence.bitDepth - 1
  const codedChromaWidth = sequence.monochrome
    ? 0
    : Math.ceil(frame.header.frameWidth / 2 ** reconstruction.chromaShiftX)
  const outputChromaWidth = sequence.monochrome
    ? 0
    : Math.ceil(frame.header.upscaledWidth / 2 ** reconstruction.chromaShiftX)
  const visibleChromaHeight = sequence.monochrome
    ? 0
    : Math.ceil(frame.header.frameHeight / 2 ** reconstruction.chromaShiftY)
  const maximumBandRows = Math.min(frame.header.frameHeight, superblockRows + 7)
  const maximumChromaBandRows = sequence.monochrome
    ? 0
    : Math.min(
        visibleChromaHeight,
        Math.ceil(maximumBandRows / 2 ** reconstruction.chromaShiftY) + reconstruction.chromaShiftY,
      )
  const upscaledY = superres
    ? allocateSampleBuffer(
        reconstruction.planes[0].data,
        frame.header.upscaledWidth * maximumBandRows,
      )
    : undefined
  const upscaledU =
    superres && !sequence.monochrome
      ? allocateSampleBuffer(
          reconstruction.planes[1].data,
          outputChromaWidth * maximumChromaBandRows,
        )
      : undefined
  const upscaledV =
    superres && !sequence.monochrome
      ? allocateSampleBuffer(
          reconstruction.planes[2].data,
          outputChromaWidth * maximumChromaBandRows,
        )
      : undefined
  const copyOrUpscale = (
    plane: Plane,
    startY: number,
    rows: number,
    sourceWidth: number,
    targetWidth: number,
    reusableOutput?: Av1SampleArray,
  ): Av1SampleArray =>
    superres
      ? upscaleAv1Rows(
          plane.data,
          plane.stride,
          sourceWidth,
          targetWidth,
          rows,
          sampleMaximum,
          startY,
          plane.storageHeight ?? plane.height,
          reusableOutput,
        )
      : copyPlaneRows(plane, startY, rows)
  const copyBand = (range: { readonly height: number; readonly y: number }): Av1DecodedRowBand => {
    const rangeEnd = Math.min(frame.header.frameHeight, range.y + range.height + 7)
    const chromaStart =
      reconstruction.chromaShiftY === 0 ? range.y : Math.max(0, (range.y - 1) >> 1)
    const chromaEnd =
      reconstruction.chromaShiftY === 0
        ? rangeEnd
        : Math.min(visibleChromaHeight, ((rangeEnd - 2) >> 1) + 2)
    const chromaRows = Math.max(0, chromaEnd - chromaStart)
    return {
      y: range.y,
      height: range.height,
      frameY: range.y,
      frame: {
        width: frame.header.upscaledWidth,
        height: frame.header.frameHeight,
        chromaWidth: outputChromaWidth,
        chromaHeight: visibleChromaHeight,
        chromaYOrigin: chromaStart,
        yOrigin: range.y,
        yStride: superres ? frame.header.upscaledWidth : reconstruction.yStride,
        chromaStride: superres ? outputChromaWidth : reconstruction.chromaStride,
        y: copyOrUpscale(
          reconstruction.planes[0],
          range.y,
          rangeEnd - range.y,
          frame.header.frameWidth,
          frame.header.upscaledWidth,
          upscaledY,
        ),
        u: sequence.monochrome
          ? copyPlaneRows(reconstruction.planes[1], 0, 0)
          : copyOrUpscale(
              reconstruction.planes[1],
              chromaStart,
              chromaRows,
              codedChromaWidth,
              outputChromaWidth,
              upscaledU,
            ),
        v: sequence.monochrome
          ? copyPlaneRows(reconstruction.planes[2], 0, 0)
          : copyOrUpscale(
              reconstruction.planes[2],
              chromaStart,
              chromaRows,
              codedChromaWidth,
              outputChromaWidth,
              upscaledV,
            ),
      },
    }
  }
  for (const range of rows) yield copyBand(range)
}

export interface Av1DeferredRestoration {
  readonly cdef: [Av1FilterPlane, Av1FilterPlane, Av1FilterPlane]
  readonly deblocked: [Av1FilterPlane, Av1FilterPlane, Av1FilterPlane]
  readonly state: Av1RestorationState
  readonly header: Av1FrameHeader
}

export type Av1EarlyFilter = typeof applyAv1DeblockAndCdef

export const decodeAv1AnimationFrame = (
  sequence: Av1SequenceHeader,
  frame: Av1Frame,
  references: readonly (Av1AnimationReference | undefined)[],
): Av1AnimationReference => {
  const { header } = frame
  const { inter } = header
  if (frame.tiles.length !== 1 || header.upscaledWidth !== header.frameWidth) {
    throw unsupportedOperation('Unsupported AV1 animation prediction tools or tile layout')
  }
  let context: Av1AnimationContext | undefined
  if (inter && inter.primaryRefFrame !== 7) {
    const slot = inter.refFrameIdx[inter.primaryRefFrame]
    context = slot === undefined ? undefined : references[slot]?.context
    if (!context) throw invalidInput('AV1 primary reference entropy state is missing')
  }
  const animation: AnimationState = {
    references,
    context,
    motion: createAv1MotionField(header, references),
  }
  const decoded = decodeRestrictedAv1Intra(
    sequence,
    frame,
    undefined,
    undefined,
    undefined,
    animation,
  )
  if (!animation.context) throw invalidInput('Missing AV1 animation entropy state')
  return {
    header,
    decoded,
    context: animation.context,
    motion: retainAv1Motion(animation.motion, header, sequence.orderHintBits),
  }
}

export const decodeRestrictedAv1Intra = (
  sequence: Av1SequenceHeader,
  frame: Av1Frame,
  deferRestoration?: (restoration: Av1DeferredRestoration) => void,
  filterDeferredFrame: Av1EarlyFilter = applyAv1DeblockAndCdef,
  tileBands?: Av1TileBands,
  animation?: AnimationState,
): Av1DecodedFrame => {
  validateRestrictedAv1Intra(sequence, frame)
  if (frame.header.inter && !animation) throw invalidInput('Missing AV1 animation references')
  if (frame.tiles.length > 1 && frame.header.allowIntrabc) {
    throw unsupportedOperation(
      'Restricted multi-tile AV1 reconstruction does not support intra block copy',
    )
  }
  const reconstruction = createReconstructionPlanes(sequence, frame)
  // Optional accelerators consume the complete map layout. The reference
  // decoder only retains maps needed by enabled filters.
  const activeOnly = !tileBands && filterDeferredFrame === applyAv1DeblockAndCdef
  const filters = createFramePostFilterState(sequence, frame, reconstruction, activeOnly)
  const postFilterState = animation?.motion ? { ...filters, motion: animation.motion } : filters
  let accelerated = false
  if (tileBands && frame.tiles.length === 1) {
    const next = tileBands(reconstruction.planes, postFilterState)
    const step = sequence.use128x128Superblock ? 128 : 64
    if (next) {
      let y = 0
      while (y < frame.header.frameHeight && next(y)) y += step
      accelerated = y >= frame.header.frameHeight
      if (!accelerated) {
        postFilterState.verticalDeblockComplete = false
        for (const plane of postFilterState.restoration) plane.types.fill(0)
      }
    }
  }
  if (!accelerated) {
    const sb = sequence.use128x128Superblock ? 128 : 64
    const sbMi = sb >> 2
    for (let tileIndex = 0; tileIndex < frame.tiles.length; tileIndex += 1) {
      const tile = frame.tiles[tileIndex]
      if (!tile) throw invalidInput('AV1 tile payload is missing')
      const decoder = new RestrictedIntraTileDecoder(
        sequence,
        frame,
        reconstruction.planes,
        tileIndex,
        false,
        postFilterState.restoration,
      )
      if (animation) decoder.loadAnimationState(animation)
      const tileMaps = decoder.postFilterState()
      for (let row = tile.miRowStart; row < tile.miRowEnd; row += sbMi) {
        decoder.decodeSuperblockRow(row, sb)
        mergeTileFilterRows(postFilterState, tileMaps, row, Math.min(sbMi, tile.miRowEnd - row))
      }
      decoder.finishTile()
    }
  }
  let decodedPlanes: [Plane, Plane, Plane]
  if (frame.header.frameWidth !== frame.header.upscaledWidth) {
    const preRestoration = applyAv1DeblockAndCdef(
      reconstruction.planes,
      frame.header,
      postFilterState,
    )
    const upscaledCdef = upscaleReconstructionPlanes(
      preRestoration.cdef,
      sequence,
      frame,
      reconstruction,
    )
    if (preRestoration.hasRestoration) {
      const upscaledDeblocked = upscaleRestorationBoundaries(
        preRestoration.deblocked,
        sequence,
        frame,
        reconstruction,
      )
      decodedPlanes = applyAv1LoopRestoration(
        upscaledDeblocked,
        upscaledCdef,
        frame.header,
        postFilterState,
      )
    } else {
      decodedPlanes = upscaledCdef
    }
  } else if (deferRestoration && !frame.header.allLossless && !frame.header.filmGrain) {
    const filtered = filterDeferredFrame(reconstruction.planes, frame.header, postFilterState, true)
    decodedPlanes = filtered.cdef
    if (filtered.hasRestoration) {
      validateRestorationState(frame.header, postFilterState)
      const { bitDepth, chromaShiftX, chromaShiftY, restoration } = postFilterState
      deferRestoration({
        ...filtered,
        state: { bitDepth, chromaShiftX, chromaShiftY, restoration },
        header: frame.header,
      })
    }
  } else {
    decodedPlanes = !frame.header.allLossless
      ? applyAv1PostFilters(reconstruction.planes, frame.header, postFilterState)
      : reconstruction.planes
  }
  const decoded: Av1DecodedFrame = {
    width: frame.header.upscaledWidth,
    height: frame.header.frameHeight,
    chromaWidth: sequence.monochrome
      ? 0
      : Math.ceil(frame.header.upscaledWidth / 2 ** reconstruction.chromaShiftX),
    chromaHeight: sequence.monochrome
      ? 0
      : Math.ceil(frame.header.frameHeight / 2 ** reconstruction.chromaShiftY),
    yStride: decodedPlanes[0].stride,
    chromaStride: sequence.monochrome ? 0 : decodedPlanes[1].stride,
    y: decodedPlanes[0].data,
    u: decodedPlanes[1].data,
    v: decodedPlanes[2].data,
  }
  // Prediction slots must remain grain-free, including hidden and spatial layers.
  if (!animation && frame.header.filmGrain)
    applyAv1FilmGrain(sequence, decoded, frame.header.filmGrain)
  return decoded
}

const clipSampleByte = (sample: number): number => Math.max(0, Math.min(255, sample))

const clampByte = (value: number): number => {
  const rounded = (value + 0.5) | 0
  return rounded < 0 ? 0 : rounded > 255 ? 255 : rounded
}

const sampleChroma = (
  plane: Av1SampleArray,
  stride: number,
  width: number,
  height: number,
  yOrigin: number,
  x: number,
  y: number,
  shiftX: number,
  shiftY: number,
  midpoint: number,
): number => {
  const left = shiftX === 0 ? x : (x - 1) >> 1
  const top = shiftY === 0 ? y : (y - 1) >> 1
  const rightWeight = shiftX === 0 ? 0 : (x & 1) === 1 ? 1 : 3
  const bottomWeight = shiftY === 0 ? 0 : (y & 1) === 1 ? 1 : 3
  const leftX = Math.max(0, Math.min(width - 1, left))
  const rightX = shiftX === 0 ? leftX : Math.max(0, Math.min(width - 1, left + 1))
  const topY = Math.max(0, Math.min(height - 1, top)) - yOrigin
  const bottomY =
    (shiftY === 0
      ? Math.max(0, Math.min(height - 1, top))
      : Math.max(0, Math.min(height - 1, top + 1))) - yOrigin
  const topLeft = plane[topY * stride + leftX] ?? midpoint
  const topRight = plane[topY * stride + rightX] ?? midpoint
  const bottomLeft = plane[bottomY * stride + leftX] ?? midpoint
  const bottomRight = plane[bottomY * stride + rightX] ?? midpoint
  const topSample = topLeft * (4 - rightWeight) + topRight * rightWeight
  const bottomSample = bottomLeft * (4 - rightWeight) + bottomRight * rightWeight
  return (topSample * (4 - bottomWeight) + bottomSample * bottomWeight) / 16
}

const sampleChroma420 = (
  plane: Av1SampleArray,
  stride: number,
  width: number,
  height: number,
  yOrigin: number,
  x: number,
  y: number,
  midpoint: number,
): number => {
  const left = (x - 1) >> 1
  const top = (y - 1) >> 1
  const rightWeight = (x & 1) === 1 ? 1 : 3
  const bottomWeight = (y & 1) === 1 ? 1 : 3
  const lastX = width - 1
  const lastY = height - 1
  const leftX = left < 0 ? 0 : left > lastX ? lastX : left
  const rightX = left + 1 < 0 ? 0 : left + 1 > lastX ? lastX : left + 1
  const topY = (top < 0 ? 0 : top > lastY ? lastY : top) - yOrigin
  const bottomY = (top + 1 < 0 ? 0 : top + 1 > lastY ? lastY : top + 1) - yOrigin
  const topRow = topY * stride
  const bottomRow = bottomY * stride
  const topLeft = plane[topRow + leftX] ?? midpoint
  const topRight = plane[topRow + rightX] ?? midpoint
  const bottomLeft = plane[bottomRow + leftX] ?? midpoint
  const bottomRight = plane[bottomRow + rightX] ?? midpoint
  const topSample = topLeft * (4 - rightWeight) + topRight * rightWeight
  const bottomSample = bottomLeft * (4 - rightWeight) + bottomRight * rightWeight
  return (topSample * (4 - bottomWeight) + bottomSample * bottomWeight) / 16
}

const sampleChroma420Interior = (
  plane: Av1SampleArray,
  stride: number,
  yOrigin: number,
  x: number,
  y: number,
): number => {
  const left = (x - 1) >> 1
  const top = ((y - 1) >> 1) - yOrigin
  const rightWeight = (x & 1) === 1 ? 1 : 3
  const bottomWeight = (y & 1) === 1 ? 1 : 3
  const topRow = top * stride + left
  const bottomRow = topRow + stride
  const topLeft = plane[topRow] ?? 0
  const topRight = plane[topRow + 1] ?? 0
  const bottomLeft = plane[bottomRow] ?? 0
  const bottomRight = plane[bottomRow + 1] ?? 0
  const topSample = topLeft * (4 - rightWeight) + topRight * rightWeight
  const bottomSample = bottomLeft * (4 - rightWeight) + bottomRight * rightWeight
  return (topSample * (4 - bottomWeight) + bottomSample * bottomWeight) / 16
}

const averagePlaneSample = (
  plane: Av1SampleArray,
  stride: number,
  width: number,
  height: number,
  yOrigin: number,
  x: number,
  y: number,
  scale: number,
): number => {
  let sum = 0
  for (let deltaY = 0; deltaY < scale; deltaY += 1) {
    const sampleY = Math.min(height - 1, y + deltaY) - yOrigin
    for (let deltaX = 0; deltaX < scale; deltaX += 1) {
      const sampleX = Math.min(width - 1, x + deltaX)
      sum += plane[sampleY * stride + sampleX] ?? 0
    }
  }
  return sum / (scale * scale)
}

const averageChromaSample = (
  plane: Av1SampleArray,
  stride: number,
  width: number,
  height: number,
  yOrigin: number,
  x: number,
  y: number,
  shiftX: number,
  shiftY: number,
  midpoint: number,
  scale: number,
): number => {
  let sum = 0
  for (let deltaY = 0; deltaY < scale; deltaY += 1) {
    for (let deltaX = 0; deltaX < scale; deltaX += 1) {
      sum += sampleChroma(
        plane,
        stride,
        width,
        height,
        yOrigin,
        x + deltaX,
        y + deltaY,
        shiftX,
        shiftY,
        midpoint,
      )
    }
  }
  return sum / (scale * scale)
}

interface Av1ColorConversion {
  readonly fullRange: boolean
  readonly matrixCoefficients: number
  readonly colorPrimaries?: number
  readonly primaries?: number
  readonly transferCharacteristics?: number
}

export interface Av1PixelRegion {
  readonly height: number
  readonly width: number
  readonly x: number
  readonly y: number
}

const clampWord = (sample: number): number => Math.max(0, Math.min(65535, Math.round(sample)))

// Unscaled 4:4:4 has one chroma sample per output pixel. Keep the
// normalization order used by the general path for exact rounding.
const writeAv1Rgba444 = (
  frame: Av1DecodedFrame,
  region: Av1PixelRegion,
  output: Uint8Array,
  offset: number,
  stride: number,
  yBias: number,
  yRange: number,
  midpoint: number,
  uvRange: number,
  redChroma: number,
  redGreenChroma: number,
  blueGreenChroma: number,
  blueChroma: number,
): Uint8Array => {
  const { y, u, v, yStride, chromaStride, yOrigin = 0, chromaYOrigin = 0 } = frame
  const rgba = new DataView(output.buffer, output.byteOffset, output.byteLength)
  for (let row = 0; row < region.height; row++) {
    let luma = (region.y + row - yOrigin) * yStride + region.x
    let chroma = (region.y + row - chromaYOrigin) * chromaStride + region.x
    let target = offset + row * stride
    for (let x = 0; x < region.width; x++, chroma++, target += 4) {
      const value = ((y[luma++] ?? 0) - yBias) / yRange
      const cb = ((u[chroma] ?? midpoint) - midpoint) / uvRange
      const cr = ((v[chroma] ?? midpoint) - midpoint) / uvRange
      let red = ((value + redChroma * cr) * 255 + 0.5) | 0
      let green = ((value - redGreenChroma * cr - blueGreenChroma * cb) * 255 + 0.5) | 0
      let blue = ((value + blueChroma * cb) * 255 + 0.5) | 0
      if ((red | green | blue) >>> 8 !== 0) {
        red = clipSampleByte(red)
        green = clipSampleByte(green)
        blue = clipSampleByte(blue)
      }
      rgba.setUint32(target, 0xff000000 | (blue << 16) | (green << 8) | red, true)
    }
  }
  return output
}

// Specialize the four-sample interpolation for unscaled 8-bit SDR.
const writeAv1Rgba420Row = (
  frame: Av1DecodedFrame,
  region: Av1PixelRegion,
  rgba: DataView,
  sourceY: number,
  target: number,
  fullRange: boolean,
  redChroma: number,
  redGreenChroma: number,
  blueGreenChroma: number,
  blueChroma: number,
): void => {
  const yOrigin = frame.yOrigin ?? 0
  const chromaYOrigin = frame.chromaYOrigin ?? 0
  const yPlane = frame.y
  const uPlane = frame.u
  const vPlane = frame.v
  const yStride = frame.yStride
  const chromaStride = frame.chromaStride
  const chromaWidth = frame.chromaWidth
  const chromaHeight = frame.chromaHeight
  const lumaGain = fullRange ? 1 : 255 / 219
  const lumaBias = fullRange ? 0 : -16 * lumaGain
  const chromaGain = fullRange ? 1 : 255 / 224
  const crRed = redChroma * chromaGain
  const crGreen = redGreenChroma * chromaGain
  const cbGreen = blueGreenChroma * chromaGain
  const cbBlue = blueChroma * chromaGain
  const midpoint = 128
  const endX = region.x + region.width
  const lumaRow = (sourceY - yOrigin) * yStride
  const top = (sourceY - 1) >> 1
  const topRow = (Math.max(0, top) - chromaYOrigin) * chromaStride
  const bottomRow = (Math.min(chromaHeight - 1, top + 1) - chromaYOrigin) * chromaStride
  const bottomWeight = (sourceY & 1) === 1 ? 1 : 3
  const topWeight = 4 - bottomWeight
  const first = Math.max(0, (region.x - 1) >> 1)
  // The 12-bit weighted sums for U and V fit in separate halfwords,
  // so both channels can share each multiply.
  let left = 0
  let next =
    ((uPlane[topRow + first] ?? midpoint) | ((vPlane[topRow + first] ?? midpoint) << 16)) *
      topWeight +
    ((uPlane[bottomRow + first] ?? midpoint) | ((vPlane[bottomRow + first] ?? midpoint) << 16)) *
      bottomWeight
  for (let sourceX = region.x; sourceX < endX; sourceX++) {
    // Adjacent luma samples share a pair of vertical chroma sums.
    if (sourceX === region.x || (sourceX & 1) !== 0) {
      left = next
      const right = Math.min((sourceX + 1) >> 1, chromaWidth - 1)
      next =
        ((uPlane[topRow + right] ?? midpoint) | ((vPlane[topRow + right] ?? midpoint) << 16)) *
          topWeight +
        ((uPlane[bottomRow + right] ?? midpoint) |
          ((vPlane[bottomRow + right] ?? midpoint) << 16)) *
          bottomWeight
    }
    const rightWeight = (sourceX & 1) === 1 ? 1 : 3
    const chroma = Math.imul(left, 4 - rightWeight) + Math.imul(next, rightWeight)
    const cb = (chroma & 4095) / 16 - midpoint
    const cr = (chroma >>> 16) / 16 - midpoint
    const y = (yPlane[lumaRow + sourceX] ?? 0) * lumaGain + lumaBias
    let red = (y + crRed * cr + 0.5) | 0
    let green = (y - crGreen * cr - cbGreen * cb + 0.5) | 0
    let blue = (y + cbBlue * cb + 0.5) | 0
    if ((red | green | blue) >>> 8 !== 0) {
      red = clipSampleByte(red)
      green = clipSampleByte(green)
      blue = clipSampleByte(blue)
    }
    rgba.setUint32(target, 0xff000000 | (blue << 16) | (green << 8) | red, true)
    target += 4
  }
}

export const av1ToRgbaRegion = (
  sequence: Av1SequenceHeader,
  frame: Av1DecodedFrame,
  region: Av1PixelRegion,
  color: Av1ColorConversion = sequence,
  scaleDenominator: 1 | 2 | 4 | 8 = 1,
  toneMap?: NclxHdrToneMap,
  destination?: { readonly data: Uint8Array; readonly offset: number; readonly stride: number },
  pixelFormat: 'rgba8' | 'rgba16' = 'rgba8',
): Uint8Array => {
  if (
    !Number.isSafeInteger(region.x) ||
    !Number.isSafeInteger(region.y) ||
    !Number.isSafeInteger(region.width) ||
    !Number.isSafeInteger(region.height) ||
    region.x < 0 ||
    region.y < 0 ||
    region.width < 1 ||
    region.height < 1 ||
    region.x + (region.width - 1) * scaleDenominator >= frame.width ||
    region.y + (region.height - 1) * scaleDenominator >= frame.height
  ) {
    throw invalidInput('AV1 RGBA output region is invalid')
  }
  const ycgco = color.matrixCoefficients === 8
  if (
    ycgco &&
    (!color.fullRange || sequence.chromaSubsampling !== '444' || sequence.bitDepth !== 8 || toneMap)
  ) {
    throw unsupportedOperation('AV1 YCgCo requires full-range 8-bit 4:4:4 SDR samples')
  }
  const deep = pixelFormat === 'rgba16'
  if (deep && (toneMap || ycgco || scaleDenominator !== 1 || color.matrixCoefficients === 10)) {
    throw unsupportedOperation('16-bit AVIF output requires unscaled SDR samples')
  }
  // A grid cell can write into its columns of a shared RGBA band.
  const rowBytes = region.width * (deep ? 8 : 4)
  const output = destination?.data ?? new Uint8Array(rowBytes * region.height)
  const stride = destination?.stride ?? rowBytes
  const offset = destination?.offset ?? 0
  if (
    destination &&
    (!Number.isSafeInteger(stride) ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset + rowBytes > stride ||
      (region.height - 1) * stride + offset + rowBytes > output.byteLength)
  ) {
    throw invalidInput('AV1 RGBA output band is invalid')
  }
  const sampleMaximum = 2 ** sequence.bitDepth - 1
  const sampleMidpoint = 1 << (sequence.bitDepth - 1)
  const rangeScale = 2 ** (sequence.bitDepth - 8)
  const limitedLumaMinimum = 16 * rangeScale
  const limitedLumaRange = 219 * rangeScale
  const limitedChromaRange = 224 * rangeScale
  const yOrigin = frame.yOrigin ?? 0
  const chromaYOrigin = frame.chromaYOrigin ?? 0
  // Keep high-depth samples through range expansion and chroma interpolation.
  // The row pipeline stores every 16-bit component in big-endian byte order.
  const words = deep ? new DataView(output.buffer, output.byteOffset, output.byteLength) : undefined
  if (sequence.monochrome) {
    if (words) {
      const bias = color.fullRange ? 0 : limitedLumaMinimum
      const gain = 65535 / (color.fullRange ? sampleMaximum : limitedLumaRange)
      for (let y = 0; y < region.height; y++) {
        let target = offset + y * stride
        let source = (region.y + y - yOrigin) * frame.yStride + region.x
        for (let x = 0; x < region.width; x++, target += 8) {
          const sample = clampWord(((frame.y[source++] ?? 0) - bias) * gain)
          words.setUint32(target, sample * 65537)
          words.setUint32(target + 4, (sample << 16) | 65535)
        }
      }
      return output
    }
    for (let localY = 0; localY < region.height; localY += 1) {
      const sourceY = region.y + localY * scaleDenominator
      for (let localX = 0; localX < region.width; localX += 1) {
        const sourceX = region.x + localX * scaleDenominator
        const luma =
          scaleDenominator === 1
            ? (frame.y[(sourceY - yOrigin) * frame.yStride + sourceX] ?? 0)
            : averagePlaneSample(
                frame.y,
                frame.yStride,
                frame.width,
                frame.height,
                yOrigin,
                sourceX,
                sourceY,
                scaleDenominator,
              )
        const encoded = color.fullRange
          ? luma / sampleMaximum
          : (luma - limitedLumaMinimum) / limitedLumaRange
        const target = offset + localY * stride + localX * 4
        if (toneMap) writeNclxHdrToneMappedRgba(output, target, encoded, encoded, encoded, toneMap)
        else {
          const sample = clampByte(encoded * 255)
          output[target] = sample
          output[target + 1] = sample
          output[target + 2] = sample
          output[target + 3] = 255
        }
      }
    }
    return output
  }
  if (color.matrixCoefficients === 0) {
    if (sequence.chromaSubsampling !== '444' || !color.fullRange) {
      throw invalidInput('AV1 identity color transform requires full-range YUV 4:4:4')
    }
    if (words) {
      const gain = 65535 / sampleMaximum
      for (let y = 0; y < region.height; y++) {
        let target = offset + y * stride
        let luma = (region.y + y - yOrigin) * frame.yStride + region.x
        let chroma = (region.y + y - chromaYOrigin) * frame.chromaStride + region.x
        for (let x = 0; x < region.width; x++, target += 8, chroma++) {
          words.setUint16(target, Math.round((frame.v[chroma] ?? 0) * gain))
          words.setUint16(target + 2, Math.round((frame.y[luma++] ?? 0) * gain))
          words.setUint16(target + 4, Math.round((frame.u[chroma] ?? 0) * gain))
          words.setUint16(target + 6, 65535)
        }
      }
      return output
    }
    for (let localY = 0; localY < region.height; localY += 1) {
      const sourceY = region.y + localY * scaleDenominator
      for (let localX = 0; localX < region.width; localX += 1) {
        const sourceX = region.x + localX * scaleDenominator
        const luma =
          scaleDenominator === 1
            ? (frame.y[(sourceY - yOrigin) * frame.yStride + sourceX] ?? 0)
            : averagePlaneSample(
                frame.y,
                frame.yStride,
                frame.width,
                frame.height,
                yOrigin,
                sourceX,
                sourceY,
                scaleDenominator,
              )
        const chromaOffset = (sourceY - chromaYOrigin) * frame.chromaStride + sourceX
        const target = offset + localY * stride + localX * 4
        const encodedRed =
          (scaleDenominator === 1
            ? (frame.v[chromaOffset] ?? 0)
            : averagePlaneSample(
                frame.v,
                frame.chromaStride,
                frame.chromaWidth,
                frame.chromaHeight,
                chromaYOrigin,
                sourceX,
                sourceY,
                scaleDenominator,
              )) / sampleMaximum
        const encodedGreen = luma / sampleMaximum
        const encodedBlue =
          (scaleDenominator === 1
            ? (frame.u[chromaOffset] ?? 0)
            : averagePlaneSample(
                frame.u,
                frame.chromaStride,
                frame.chromaWidth,
                frame.chromaHeight,
                chromaYOrigin,
                sourceX,
                sourceY,
                scaleDenominator,
              )) / sampleMaximum
        if (toneMap) {
          writeNclxHdrToneMappedRgba(output, target, encodedRed, encodedGreen, encodedBlue, toneMap)
        } else {
          output[target] = clampByte(encodedRed * 255)
          output[target + 1] = clampByte(encodedGreen * 255)
          output[target + 2] = clampByte(encodedBlue * 255)
          output[target + 3] = 255
        }
      }
    }
    return output
  }
  if (ycgco) {
    const sample = (plane: Av1SampleArray, stride: number, origin: number, x: number, y: number) =>
      scaleDenominator === 1
        ? (plane[(y - origin) * stride + x] ?? 0)
        : averagePlaneSample(
            plane,
            stride,
            frame.width,
            frame.height,
            origin,
            x,
            y,
            scaleDenominator,
          )
    for (let localY = 0; localY < region.height; localY++) {
      let target = offset + localY * stride
      const y = region.y + localY * scaleDenominator
      for (let localX = 0; localX < region.width; localX++) {
        const x = region.x + localX * scaleDenominator
        const luma = sample(frame.y, frame.yStride, yOrigin, x, y)
        const cg = sample(frame.u, frame.chromaStride, chromaYOrigin, x, y) - 128
        const co = sample(frame.v, frame.chromaStride, chromaYOrigin, x, y) - 128
        output[target++] = clampByte(luma - cg + co)
        output[target++] = clampByte(luma + cg)
        output[target++] = clampByte(luma - cg - co)
        output[target++] = 255
      }
    }
    return output
  }
  const derivedWeights =
    color.matrixCoefficients === 12
      ? nclxLumaCoefficients(color.primaries ?? color.colorPrimaries ?? 2)
      : undefined
  const redWeight =
    derivedWeights?.[0] ??
    (color.matrixCoefficients === 1 ? 0.2126 : color.matrixCoefficients === 9 ? 0.2627 : 0.299)
  const blueWeight =
    derivedWeights?.[2] ??
    (color.matrixCoefficients === 1 ? 0.0722 : color.matrixCoefficients === 9 ? 0.0593 : 0.114)
  const greenWeight = 1 - redWeight - blueWeight
  const redChroma = 2 * (1 - redWeight)
  const blueChroma = 2 * (1 - blueWeight)
  const redGreenChroma = (2 * redWeight * (1 - redWeight)) / greenWeight
  const blueGreenChroma = (2 * blueWeight * (1 - blueWeight)) / greenWeight
  if (words) {
    const bias = color.fullRange ? 0 : limitedLumaMinimum
    const yGain = 65535 / (color.fullRange ? sampleMaximum : limitedLumaRange)
    const uvGain = 65535 / (color.fullRange ? sampleMaximum : limitedChromaRange)
    const shiftX = sequence.chromaSubsampling === '444' ? 0 : 1
    const shiftY = sequence.chromaSubsampling === '420' ? 1 : 0
    const { chromaStride, chromaWidth, chromaHeight } = frame
    for (let y = 0; y < region.height; y++) {
      const sourceY = region.y + y
      let target = offset + y * stride
      let luma = (sourceY - yOrigin) * frame.yStride + region.x
      for (let x = region.x; x < region.x + region.width; x++, target += 8) {
        const y16 = ((frame.y[luma++] ?? 0) - bias) * yGain
        const u = sampleChroma(
          frame.u,
          chromaStride,
          chromaWidth,
          chromaHeight,
          chromaYOrigin,
          x,
          sourceY,
          shiftX,
          shiftY,
          sampleMidpoint,
        )
        const v = sampleChroma(
          frame.v,
          chromaStride,
          chromaWidth,
          chromaHeight,
          chromaYOrigin,
          x,
          sourceY,
          shiftX,
          shiftY,
          sampleMidpoint,
        )
        const cb = (u - sampleMidpoint) * uvGain
        const cr = (v - sampleMidpoint) * uvGain
        words.setUint16(target, clampWord(y16 + redChroma * cr))
        words.setUint16(target + 2, clampWord(y16 - redGreenChroma * cr - blueGreenChroma * cb))
        words.setUint16(target + 4, clampWord(y16 + blueChroma * cb))
        words.setUint16(target + 6, 65535)
      }
    }
    return output
  }
  if (
    sequence.chromaSubsampling === '444' &&
    scaleDenominator === 1 &&
    !toneMap &&
    color.matrixCoefficients !== 10
  ) {
    return writeAv1Rgba444(
      frame,
      region,
      output,
      offset,
      stride,
      color.fullRange ? 0 : limitedLumaMinimum,
      color.fullRange ? sampleMaximum : limitedLumaRange,
      sampleMidpoint,
      color.fullRange ? sampleMaximum : limitedChromaRange,
      redChroma,
      redGreenChroma,
      blueGreenChroma,
      blueChroma,
    )
  }
  if (
    sequence.chromaSubsampling === '420' &&
    scaleDenominator === 1 &&
    sequence.bitDepth === 8 &&
    !toneMap &&
    color.matrixCoefficients !== 10
  ) {
    const rgba = new DataView(output.buffer, output.byteOffset, output.byteLength)
    for (let row = 0; row < region.height; row++) {
      writeAv1Rgba420Row(
        frame,
        region,
        rgba,
        region.y + row,
        offset + row * stride,
        color.fullRange,
        redChroma,
        redGreenChroma,
        blueGreenChroma,
        blueChroma,
      )
    }
    return output
  }
  const transferCharacteristics = color.transferCharacteristics ?? sequence.transferCharacteristics
  const toLinear = toneMap
    ? (encoded: number): number => nclxHdrToLinear(toneMap, encoded)
    : (encoded: number): number => nclxToLinear(transferCharacteristics, encoded)
  const convert = (luma: number, cb: number, cr: number, target: number): void => {
    const adjustedLuma = color.fullRange
      ? luma / sampleMaximum
      : (luma - limitedLumaMinimum) / limitedLumaRange
    const adjustedCb =
      (cb - sampleMidpoint) / (color.fullRange ? sampleMaximum : limitedChromaRange)
    const adjustedCr =
      (cr - sampleMidpoint) / (color.fullRange ? sampleMaximum : limitedChromaRange)
    if (color.matrixCoefficients === 10) {
      const encodedRed = adjustedLuma + adjustedCr * (adjustedCr <= 0 ? 1.7184 : 0.9936)
      const encodedBlue = adjustedLuma + adjustedCb * (adjustedCb <= 0 ? 1.9404 : 1.5816)
      const linearRed = toLinear(encodedRed)
      const linearBlue = toLinear(encodedBlue)
      const linearGreen =
        (toLinear(adjustedLuma) - 0.2627 * linearRed - 0.0593 * linearBlue) / 0.678
      if (toneMap) {
        writeNclxHdrLinearToneMappedRgba(
          output,
          target,
          linearRed,
          linearGreen,
          linearBlue,
          toneMap,
        )
      } else {
        output[target] = clampByte(nclxFromLinear(transferCharacteristics, linearRed) * 255)
        output[target + 1] = clampByte(nclxFromLinear(transferCharacteristics, linearGreen) * 255)
        output[target + 2] = clampByte(nclxFromLinear(transferCharacteristics, linearBlue) * 255)
        output[target + 3] = 255
      }
      return
    }
    const red = adjustedLuma + redChroma * adjustedCr
    const green = adjustedLuma - redGreenChroma * adjustedCr - blueGreenChroma * adjustedCb
    const blue = adjustedLuma + blueChroma * adjustedCb
    if (toneMap) writeNclxHdrToneMappedRgba(output, target, red, green, blue, toneMap)
    else {
      output[target] = clampByte(red * 255)
      output[target + 1] = clampByte(green * 255)
      output[target + 2] = clampByte(blue * 255)
      output[target + 3] = 255
    }
  }
  if (sequence.chromaSubsampling === '444') {
    for (let localY = 0; localY < region.height; localY += 1) {
      const sourceY = region.y + localY * scaleDenominator
      for (let localX = 0; localX < region.width; localX += 1) {
        const sourceX = region.x + localX * scaleDenominator
        const chromaOffset = (sourceY - chromaYOrigin) * frame.chromaStride + sourceX
        convert(
          scaleDenominator === 1
            ? (frame.y[(sourceY - yOrigin) * frame.yStride + sourceX] ?? 0)
            : averagePlaneSample(
                frame.y,
                frame.yStride,
                frame.width,
                frame.height,
                yOrigin,
                sourceX,
                sourceY,
                scaleDenominator,
              ),
          scaleDenominator === 1
            ? (frame.u[chromaOffset] ?? sampleMidpoint)
            : averagePlaneSample(
                frame.u,
                frame.chromaStride,
                frame.chromaWidth,
                frame.chromaHeight,
                chromaYOrigin,
                sourceX,
                sourceY,
                scaleDenominator,
              ),
          scaleDenominator === 1
            ? (frame.v[chromaOffset] ?? sampleMidpoint)
            : averagePlaneSample(
                frame.v,
                frame.chromaStride,
                frame.chromaWidth,
                frame.chromaHeight,
                chromaYOrigin,
                sourceX,
                sourceY,
                scaleDenominator,
              ),
          offset + localY * stride + localX * 4,
        )
      }
    }
    return output
  }
  const chromaShiftX = 1
  const chromaShiftY = sequence.chromaSubsampling === '420' ? 1 : 0
  if (chromaShiftY === 1 && scaleDenominator === 1) {
    const yPlane = frame.y
    const uPlane = frame.u
    const vPlane = frame.v
    const yStride = frame.yStride
    const chromaStride = frame.chromaStride
    const chromaWidth = frame.chromaWidth
    const chromaHeight = frame.chromaHeight
    const chromaXLimit = chromaWidth * 2 - 1
    const chromaYLimit = chromaHeight * 2 - 1
    for (let localY = 0; localY < region.height; localY += 1) {
      const sourceY = region.y + localY
      const lumaRow = (sourceY - yOrigin) * yStride
      const chromaInteriorY = chromaYOrigin === 0 && sourceY >= 1 && sourceY < chromaYLimit
      for (let localX = 0; localX < region.width; localX += 1) {
        const sourceX = region.x + localX
        const chromaInterior = chromaInteriorY && sourceX >= 1 && sourceX < chromaXLimit
        convert(
          yPlane[lumaRow + sourceX] ?? 0,
          chromaInterior
            ? sampleChroma420Interior(uPlane, chromaStride, chromaYOrigin, sourceX, sourceY)
            : sampleChroma420(
                uPlane,
                chromaStride,
                chromaWidth,
                chromaHeight,
                chromaYOrigin,
                sourceX,
                sourceY,
                sampleMidpoint,
              ),
          chromaInterior
            ? sampleChroma420Interior(vPlane, chromaStride, chromaYOrigin, sourceX, sourceY)
            : sampleChroma420(
                vPlane,
                chromaStride,
                chromaWidth,
                chromaHeight,
                chromaYOrigin,
                sourceX,
                sourceY,
                sampleMidpoint,
              ),
          offset + localY * stride + localX * 4,
        )
      }
    }
    return output
  }
  for (let localY = 0; localY < region.height; localY += 1) {
    const sourceY = region.y + localY * scaleDenominator
    for (let localX = 0; localX < region.width; localX += 1) {
      const sourceX = region.x + localX * scaleDenominator
      convert(
        scaleDenominator === 1
          ? (frame.y[(sourceY - yOrigin) * frame.yStride + sourceX] ?? 0)
          : averagePlaneSample(
              frame.y,
              frame.yStride,
              frame.width,
              frame.height,
              yOrigin,
              sourceX,
              sourceY,
              scaleDenominator,
            ),
        scaleDenominator === 1
          ? sampleChroma(
              frame.u,
              frame.chromaStride,
              frame.chromaWidth,
              frame.chromaHeight,
              chromaYOrigin,
              sourceX,
              sourceY,
              chromaShiftX,
              chromaShiftY,
              sampleMidpoint,
            )
          : averageChromaSample(
              frame.u,
              frame.chromaStride,
              frame.chromaWidth,
              frame.chromaHeight,
              chromaYOrigin,
              sourceX,
              sourceY,
              chromaShiftX,
              chromaShiftY,
              sampleMidpoint,
              scaleDenominator,
            ),
        scaleDenominator === 1
          ? sampleChroma(
              frame.v,
              frame.chromaStride,
              frame.chromaWidth,
              frame.chromaHeight,
              chromaYOrigin,
              sourceX,
              sourceY,
              chromaShiftX,
              chromaShiftY,
              sampleMidpoint,
            )
          : averageChromaSample(
              frame.v,
              frame.chromaStride,
              frame.chromaWidth,
              frame.chromaHeight,
              chromaYOrigin,
              sourceX,
              sourceY,
              chromaShiftX,
              chromaShiftY,
              sampleMidpoint,
              scaleDenominator,
            ),
        offset + localY * stride + localX * 4,
      )
    }
  }
  return output
}

export const av1ToRgba = (
  sequence: Av1SequenceHeader,
  frame: Av1DecodedFrame,
  color: Av1ColorConversion = sequence,
): Uint8Array =>
  av1ToRgbaRegion(sequence, frame, { x: 0, y: 0, width: frame.width, height: frame.height }, color)
