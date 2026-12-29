{
  "targets": [{
    "target_name": "directory_attributes",
    "sources": ["directory_attributes.cc"],
    "libraries!": ["-l\"<(node_lib_file)\""],
    "libraries": ["-l\"<(node_root_dir)/<(target_arch)/node.lib\""],
    "defines": ["NAPI_VERSION=8", "NOMINMAX"],
    "msvs_settings": {
      "VCCLCompilerTool": { "ExceptionHandling": 1 }
    }
  }]
}
