// A detailed still image is at most 900,000 bytes before Base64. The
// interactive preview has its own smaller budget and separate pipe.
export const maxComputerImageBase64 = 1_200_000;
export const maxComputerResponse = maxComputerImageBase64 + 128 * 1024;
