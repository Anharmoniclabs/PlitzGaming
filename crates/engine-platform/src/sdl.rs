//! Minimal SDL2 runtime binding. All SDL objects stay on this thread and are
//! destroyed before the library unloads. SDL headers are unnecessary at build time.
use libloading::Library;
use std::ffi::{c_char, c_int, c_void, CStr, CString};
use std::{mem, ptr};

type Obj = *mut c_void;
type Int = c_int;
type Str = *const c_char;
type Result<T> = std::result::Result<T, String>;

#[repr(C)]
#[derive(Clone, Copy)]
pub struct Rect {
    pub x: Int,
    pub y: Int,
    pub w: Int,
    pub h: Int,
}
#[repr(C)]
struct Info {
    name: Str,
    flags: u32,
    formats_len: u32,
    formats: [u32; 16],
    max_w: Int,
    max_h: Int,
}
#[repr(C, align(8))]
struct Event([u8; 56]);
const FMT_RGBA32: u32 = if cfg!(target_endian = "little") {
    0x16762004
} else {
    0x16462004
};

macro_rules! functions {
  ($( $field:ident : $signature:ty ; $symbol:literal ),* $(,)?) => {
    struct Api { $( $field: $signature, )* _library:Library }
    impl Api {
      fn load() -> Result<Self> {
        #[cfg(target_os="windows")] let name="SDL2.dll";
        #[cfg(target_os="linux")] let name="libSDL2-2.0.so.0";
        #[cfg(target_os="macos")] let name="libSDL2.dylib";
        #[cfg(not(any(target_os="linux",target_os="windows",target_os="macos")))]
        let name="libSDL2.so";
        let sibling=std::env::current_exe().map_err(|e|e.to_string())?.with_file_name(name);
        let path=if sibling.is_file(){sibling}else{name.into()};
        // The configured SDL runtime is trusted, and _library outlives its symbols.
        let lib=unsafe{Library::new(path)}.map_err(|e|format!("SDL2 runtime unavailable ({name}): {e}"))?;
        unsafe { Ok(Self { $( $field:*lib.get::<$signature>(concat!($symbol,"\0").as_bytes()).map_err(|e|format!("SDL2 missing {}: {e}",$symbol))?, )* _library:lib }) }
      }
      fn error(&self)->String {unsafe{text((self.error)())}}
    }
  }
}
functions! {
    init:unsafe extern "C" fn(u32)->Int;"SDL_Init",
    quit:unsafe extern "C" fn();"SDL_Quit",
    error:unsafe extern "C" fn()->Str;"SDL_GetError",
    current_driver:unsafe extern "C" fn()->Str;"SDL_GetCurrentVideoDriver",
    num_drivers:unsafe extern "C" fn()->Int;"SDL_GetNumRenderDrivers",
    driver_info:unsafe extern "C" fn(Int,*mut Info)->Int;"SDL_GetRenderDriverInfo",
    create_window:unsafe extern "C" fn(Str,Int,Int,Int,Int,u32)->Obj;"SDL_CreateWindow",
    destroy_window:unsafe extern "C" fn(Obj);"SDL_DestroyWindow",
    title:unsafe extern "C" fn(Obj,Str);"SDL_SetWindowTitle",
    renderer:unsafe extern "C" fn(Obj,Int,u32)->Obj;"SDL_CreateRenderer",
    destroy_renderer:unsafe extern "C" fn(Obj);"SDL_DestroyRenderer",
    renderer_info:unsafe extern "C" fn(Obj,*mut Info)->Int;"SDL_GetRendererInfo",
    output_size:unsafe extern "C" fn(Obj,*mut Int,*mut Int)->Int;"SDL_GetRendererOutputSize",
    draw_color:unsafe extern "C" fn(Obj,u8,u8,u8,u8)->Int;"SDL_SetRenderDrawColor",
    clear:unsafe extern "C" fn(Obj)->Int;"SDL_RenderClear",
    fill:unsafe extern "C" fn(Obj,*const Rect)->Int;"SDL_RenderFillRect",
    line:unsafe extern "C" fn(Obj,Int,Int,Int,Int)->Int;"SDL_RenderDrawLine",
    pixels:unsafe extern "C" fn(Obj,*const Rect,u32,*mut c_void,Int)->Int;"SDL_RenderReadPixels",
    present:unsafe extern "C" fn(Obj);"SDL_RenderPresent",
    poll:unsafe extern "C" fn(*mut Event)->Int;"SDL_PollEvent",
    keyboard:unsafe extern "C" fn(*mut Int)->*const u8;"SDL_GetKeyboardState",
    current_gl:unsafe extern "C" fn()->Obj;"SDL_GL_GetCurrentContext",
    gl_proc:unsafe extern "C" fn(Str)->Obj;"SDL_GL_GetProcAddress",
}
unsafe fn text(p: Str) -> String {
    if p.is_null() {
        String::new()
    } else {
        unsafe { CStr::from_ptr(p) }.to_string_lossy().into_owned()
    }
}

pub struct Sdl {
    api: Api,
    win: Obj,
    renderer: Obj,
    pub width: Int,
    pub height: Int,
}
pub struct Device {
    pub video: String,
    pub renderer: String,
    pub options: Vec<String>,
    pub flags: u32,
    pub gl_vendor: String,
    pub gl_renderer: String,
    pub gl_version: String,
}
impl Sdl {
    pub fn open(w: Int, h: Int, dummy: bool) -> Result<Self> {
        // Executable startup, before any threads or SDL calls.
        if dummy {
            std::env::set_var("SDL_VIDEODRIVER", "dummy");
        }
        let api = Api::load()?;
        unsafe {
            if (api.init)(0x20) != 0 {
                let error = api.error();
                (api.quit)();
                return Err(error);
            }
            let mut out = Self {
                api,
                win: ptr::null_mut(),
                renderer: ptr::null_mut(),
                width: w,
                height: h,
            };
            out.win = (out.api.create_window)(
                c"Plitz Gaming".as_ptr(),
                0x2fff0000,
                0x2fff0000,
                w,
                h,
                if dummy { 8 } else { 4 },
            );
            if out.win.is_null() {
                return Err(out.api.error());
            }
            out.renderer = (out.api.renderer)(out.win, -1, if dummy { 1 } else { 2 });
            if out.renderer.is_null() && !dummy {
                out.renderer = (out.api.renderer)(out.win, -1, 0);
            }
            if out.renderer.is_null() {
                return Err(out.api.error());
            }
            if (out.api.output_size)(out.renderer, &mut out.width, &mut out.height) != 0 {
                return Err(out.api.error());
            }
            if !(2..=8192).contains(&out.width) || !(2..=8192).contains(&out.height) {
                return Err("unexpected output size".into());
            }
            Ok(out)
        }
    }
    pub fn device(&self) -> Result<Device> {
        unsafe {
            let mut info: Info = mem::zeroed();
            if (self.api.renderer_info)(self.renderer, &mut info) != 0 {
                return Err(self.api.error());
            }
            let mut options = Vec::new();
            for i in 0..(self.api.num_drivers)() {
                let mut opt: Info = mem::zeroed();
                if (self.api.driver_info)(i, &mut opt) == 0 {
                    options.push(text(opt.name));
                }
            }
            let mut device = Device {
                video: text((self.api.current_driver)()),
                renderer: text(info.name),
                options,
                flags: info.flags,
                gl_vendor: String::new(),
                gl_renderer: String::new(),
                gl_version: String::new(),
            };
            if !((self.api.current_gl)()).is_null()
                && device.renderer.to_lowercase().contains("opengl")
            {
                let address = (self.api.gl_proc)(c"glGetString".as_ptr());
                if !address.is_null() {
                    let read: unsafe extern "system" fn(u32) -> Str = mem::transmute(address);
                    device.gl_vendor = text(read(0x1f00));
                    device.gl_renderer = text(read(0x1f01));
                    device.gl_version = text(read(0x1f02));
                }
            }
            Ok(device)
        }
    }
    fn ok(&self, rc: Int) -> Result<()> {
        if rc < 0 {
            Err(self.api.error())
        } else {
            Ok(())
        }
    }
    fn color(&self, rgb: [u8; 3]) -> Result<()> {
        self.ok(unsafe { (self.api.draw_color)(self.renderer, rgb[0], rgb[1], rgb[2], 255) })
    }
    pub fn clear(&self, rgb: [u8; 3]) -> Result<()> {
        self.color(rgb)?;
        self.ok(unsafe { (self.api.clear)(self.renderer) })
    }
    pub fn fill(&self, rect: Rect, rgb: [u8; 3]) -> Result<()> {
        self.color(rgb)?;
        self.ok(unsafe { (self.api.fill)(self.renderer, &rect) })
    }
    pub fn line(&self, a: (Int, Int), b: (Int, Int), rgb: [u8; 3]) -> Result<()> {
        self.color(rgb)?;
        self.ok(unsafe { (self.api.line)(self.renderer, a.0, a.1, b.0, b.1) })
    }
    pub fn present(&self) {
        unsafe { (self.api.present)(self.renderer) }
    }
    pub fn read(&self) -> Result<Vec<u8>> {
        let mut data = vec![0; self.width as usize * self.height as usize * 4];
        self.ok(unsafe {
            (self.api.pixels)(
                self.renderer,
                ptr::null(),
                FMT_RGBA32,
                data.as_mut_ptr().cast(),
                self.width * 4,
            )
        })?;
        Ok(data)
    }
    pub fn closed(&self) -> bool {
        let mut ev = Event([0; 56]);
        unsafe {
            while (self.api.poll)(&mut ev) != 0 {
                let typ = u32::from_ne_bytes([ev.0[0], ev.0[1], ev.0[2], ev.0[3]]);
                if typ == 0x100 {
                    return true;
                }
            }
        }
        false
    }
    pub fn keys(&self) -> &[u8] {
        let mut count = 0;
        let p = unsafe { (self.api.keyboard)(&mut count) };
        if p.is_null() || count <= 0 {
            &[]
        } else {
            unsafe { std::slice::from_raw_parts(p, count as usize) }
        }
    }
    pub fn title(&self, title: &str) {
        if let Ok(t) = CString::new(title) {
            unsafe { (self.api.title)(self.win, t.as_ptr()) }
        }
    }
}
impl Drop for Sdl {
    fn drop(&mut self) {
        unsafe {
            if !self.renderer.is_null() {
                (self.api.destroy_renderer)(self.renderer);
            }
            if !self.win.is_null() {
                (self.api.destroy_window)(self.win);
            }
            (self.api.quit)();
        }
    }
}
