Pod::Spec.new do |s|
  s.name           = 'ClipboardHintModule'
  s.version        = '1.0.0'
  s.summary        = 'Checks whether the clipboard holds a link without reading it'
  s.description    = 'Checks whether the clipboard holds a link without reading it'
  s.author         = 'ZKPassport'
  s.homepage       = 'https://zkpassport.id'
  s.platforms      = {
    :ios => '16.4',
  }
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }

  s.source_files = "**/*.{h,m,mm,swift,hpp,cpp}"
end
