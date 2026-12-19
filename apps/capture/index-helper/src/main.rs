use arvid_index::args::Mode;

fn main() {
    let Some(mode) = arvid_index::args::parse_mode(std::env::args_os().skip(1)) else {
        eprintln!("arvid-index: usage: arvid-index --events <folder> --index <folder>/<index file> [--logs <folder> --arvid-version <version>] [--team <folder>], or arvid-index mcp [--index <folder>/<index file>], or arvid-index check <folder>");
        std::process::exit(2);
    };
    let code = match mode {
        Mode::Serve(args) => arvid_index::protocol::run(args),
        Mode::Mcp(m) => arvid_index::mcp::run(m.index),
        Mode::Check(folder) => arvid_index::check::run(&folder),
    };
    std::process::exit(code);
}
