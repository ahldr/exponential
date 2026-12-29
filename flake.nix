{
  description = "Exponential Rust and web development environment";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";

  outputs =
    { nixpkgs, ... }:
    let
      systems = [
        "aarch64-darwin"
        "aarch64-linux"
        "x86_64-linux"
      ];
      forSystems = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
      npmRoot = ./crates/daemon/web;
      webSource = pkgs: pkgs.lib.cleanSourceWith {
        src = npmRoot;
        name = "exponential-web-source";
        filter = path: _type: builtins.baseNameOf path != "node_modules";
      };
      npmModules = pkgs: pkgs.importNpmLock.buildNodeModules {
        package = builtins.fromJSON (builtins.readFile (npmRoot + "/package.json"));
        packageLock = builtins.fromJSON (builtins.readFile (npmRoot + "/package-lock.json"));
        inherit (pkgs) nodejs;
      };
    in
    {
      devShells = forSystems (
        pkgs:
        let
          rustTools = with pkgs; [
            cargo
            clippy
            just
            nodejs
            rustc
            rustfmt
          ];
        in
        {
          default = pkgs.mkShell {
            packages = rustTools ++ [ pkgs.importNpmLock.hooks.linkNodeModulesHook ];
            npmRoot = "crates/daemon/web";
            npmDeps = npmModules pkgs;
            shellHook = ''
              if ! linkNodeModulesHook >&2; then
                exit 1
              fi
            '';
          };
        }
      );
      checks = forSystems (pkgs: {
        web-bundle = pkgs.runCommand "exponential-web-bundle" {
          nativeBuildInputs = [ pkgs.nodejs ];
        } ''
          mkdir web
          cp -R ${webSource pkgs}/. web/
          ln -s ${npmModules pkgs}/node_modules web/node_modules
          node web/build-web.mjs "$out" app client visual
          node --check "$out/app.js"
          node --check "$out/client.cjs"
          node --check "$out/visual.js"
        '';
      });
    };
}
