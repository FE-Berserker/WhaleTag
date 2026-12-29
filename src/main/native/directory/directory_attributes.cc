// Optional Windows accelerator, called only by the directory worker. The
// OS already supplies attributes with directory records. Join those records
// to the exact selected names, never interpret a supplied name as a path.
#include <node_api.h>
#include <windows.h>
#include <cstdint>
#include <string>
#include <unordered_map>

namespace {
struct Search {
  HANDLE handle;
  ~Search() { if (handle != INVALID_HANDLE_VALUE) FindClose(handle); }
};

bool readText(napi_env env, napi_value input, std::wstring& text) {
  size_t size = 0;
  if (napi_get_value_string_utf16(env, input, nullptr, 0, &size) != napi_ok ||
      size == 0 || size > 32760) return false;
  std::u16string str(size + 1, 0);
  size_t written = 0;
  if (napi_get_value_string_utf16(env, input, &str[0], size + 1, &written) != napi_ok ||
      written != size || str.find(u'\0') != size) return false;
  text.assign(str.begin(), str.begin() + size);
  return true;
}

napi_value read(napi_env env, napi_callback_info info) {
  napi_value miss;
  napi_get_null(env, &miss);
  size_t argc = 2;
  napi_value args[2];
  uint32_t count = 0;
  std::wstring dir;
  if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok ||
      argc != 2 || !readText(env, args[0], dir) ||
      napi_get_array_length(env, args[1], &count) != napi_ok || count == 0 || count > 10001)
    return miss;

  // Skip device paths, shares and removable/network drives. The caller
  // provides an absolute normalized local directory with a trailing slash.
  if (dir.size() < 3 || dir[1] != L':' || dir[2] != L'\\' || dir.back() != L'\\' ||
      dir.find_first_of(L"*?") != std::wstring::npos ||
      GetDriveTypeW(dir.substr(0, 3).c_str()) != DRIVE_FIXED) return miss;

  std::unordered_map<std::wstring, uint32_t> positions;
  positions.reserve(count);
  for (uint32_t i = 0; i < count; ++i) {
    napi_value value;
    std::wstring name;
    if (napi_get_element(env, args[1], i, &value) != napi_ok || !readText(env, value, name) ||
        !positions.emplace(std::move(name), i).second) return miss;
  }

  napi_value buffer, result;
  void* data = nullptr;
  if (napi_create_arraybuffer(env, count * 2 * sizeof(double), &data, &buffer) != napi_ok ||
      napi_create_typedarray(env, napi_float64_array, count * 2, buffer, 0, &result) != napi_ok)
    return miss;
  double* values = static_cast<double*>(data);
  WIN32_FIND_DATAW file;
  Search search{FindFirstFileExW((L"\\\\?\\" + dir + L"*").c_str(), FindExInfoBasic, &file,
                                FindExSearchNameMatch, nullptr, FIND_FIRST_EX_LARGE_FETCH)};
  if (search.handle == INVALID_HANDLE_VALUE) return miss;
  // Bound the extra work if the selected set is scattered in a huge tree.
  uint32_t budget = count * 8 + 1024;
  do {
    auto match = positions.find(file.cFileName);
    if (match == positions.end()) continue;
    if (file.dwFileAttributes & (FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DEVICE |
                                 FILE_ATTRIBUTE_OFFLINE)) return miss;
    const uint64_t bytes = (uint64_t(file.nFileSizeHigh) << 32) | file.nFileSizeLow;
    const uint64_t ticks = (uint64_t(file.ftLastWriteTime.dwHighDateTime) << 32) |
                           file.ftLastWriteTime.dwLowDateTime;
    if (ticks < 116444736000000000ULL || ticks > 0x7fffffffffffffffULL) return miss;
    const uint32_t index = match->second * 2;
    values[index] = (file.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) ? -1 : double(bytes);
    // Match fs.Stats.mtime, including its rounding to the nearest millisecond.
    const uint64_t unixTicks = ticks - 116444736000000000ULL;
    const double ms = double(unixTicks / 10000000) * 1000 + double(unixTicks % 10000000) / 10000;
    values[index + 1] = double(uint64_t(ms + 0.5));
    positions.erase(match);
    if (positions.empty()) return result;
  } while (--budget && FindNextFileW(search.handle, &file));
  // Missing, renamed, unsupported or inaccessible entries require real
  // stat/lstat. Never hand a partial buffer back to JavaScript.
  return miss;
}

napi_value attributes(napi_env env, napi_callback_info info) {
  try {
    return read(env, info);
  } catch (...) {
    napi_throw_error(env, nullptr, "Directory attributes unavailable");
    return nullptr;
  }
}
}  // namespace

NAPI_MODULE_INIT() {
  napi_value fn;
  if (napi_create_function(env, "attributes", NAPI_AUTO_LENGTH, attributes, nullptr, &fn) != napi_ok)
    return nullptr;
  return fn;
}
