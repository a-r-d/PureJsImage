export const nitfReferences = [
  {
    name: 'U_1050A.NTF',
    input: 'd290ea33363182fa44ca143ddea738470954473e20ea590c07b4bbd40fdf2c62',
    images: [
      {
        width: 1024,
        height: 1024,
        dtype: 'uint8',
        count: 1,
        expected: 'd1352b3e63dec4c6a86f36c68d79d314d436bd57b476718fcf19578349899d0d',
      },
    ],
    transform: null,
  },
  {
    name: 'rgb.ntf',
    input: '8fe5a3067f73d125938c9038d1c7b107d678f8ea9dda94fc6145b0cf92d6a12d',
    images: [
      {
        width: 50,
        height: 50,
        dtype: 'uint8',
        count: 3,
        expected: 'a960be1dace1a1a86f1ca74f952848b01826c9b29b818cad532fadd4c5dc83f5',
      },
    ],
    transform: [
      0.0035034013605442214, 0.0, -44.84202947845805, 0.0, -0.0035034013605442214,
      -22.930748299319728,
    ],
  },
  {
    name: 'sar_sicd.ntf',
    input: 'e3db831f01df2b0e408f21c424a6d228802f6ca7e355ce15b9368d947f5b7727',
    images: [
      {
        width: 10,
        height: 5,
        dtype: 'complex64',
        count: 1,
        expected: '7777f89e9b8400c9b8ac7803e01a30a3fea090eefafcad3cf6bcf432ea4e8c44',
      },
    ],
    transform: null,
  },
  {
    name: 'two_images_jp2.ntf',
    input: 'e36dea5c480533914e1ddd5f02e03f1085634b6754fe9d7f4885e09faffcc746',
    images: [
      {
        width: 20,
        height: 20,
        dtype: 'uint8',
        count: 1,
        expected: '7a12e561363385e9dfeeab326368731c030ed4b374e7f5897ac819159d2884c5',
      },
      {
        width: 20,
        height: 20,
        dtype: 'uint8',
        count: 1,
        expected: '6787d9e6c4862a90030391180fe70a501178847c234816f215579751c55f4f1a',
      },
    ],
    transform: null,
  },
  {
    name: 'two_images_jpeg.ntf',
    input: '9682104887f7738231f0bcd10712d819e46d4f38b8c74007c53c6da131f1f647',
    images: [
      {
        width: 20,
        height: 20,
        dtype: 'uint8',
        count: 1,
        expected: '7a12e561363385e9dfeeab326368731c030ed4b374e7f5897ac819159d2884c5',
      },
      {
        width: 20,
        height: 20,
        dtype: 'uint8',
        count: 1,
        expected: '6787d9e6c4862a90030391180fe70a501178847c234816f215579751c55f4f1a',
      },
    ],
    transform: null,
  },
] as const
