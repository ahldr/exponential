use std::io;

use exponential_daemon::{MethodRegistry, WebServer, WebToken};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let token = WebToken::generate()?;
    let secret = token.expose().to_owned();
    let server = WebServer::bind(
        "127.0.0.1:0".parse()?,
        token,
        MethodRegistry::with_builtins(),
    )?;
    println!("Open http://{}", server.local_addr());
    println!("Web access token: {secret}");
    println!("Press Enter to stop the service.");
    let mut line = String::new();
    io::stdin().read_line(&mut line)?;
    server.shutdown();
    Ok(())
}
