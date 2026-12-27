{
  description = "Exponential Rust development environment";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";

  outputs =
    { nixpkgs, ... }:
    let
      systems = [
        "aarch64-darwin"
        "x86_64-darwin"
        "aarch64-linux"
        "x86_64-linux"
      ];
    in
    {
      devShells = nixpkgs.lib.genAttrs systems (
        system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
          rustTools = with pkgs; [
            cargo
            clippy
            just
            rustc
            rustfmt
          ];
        in
        {
          default = pkgs.mkShell {
            packages = rustTools ++ [ pkgs.neovim-unwrapped ];
          };
        }
        // pkgs.lib.optionalAttrs (pkgs.lib.hasSuffix "-linux" system) {
          ui = pkgs.mkShell {
            packages = rustTools ++ (with pkgs; [
              setxkbmap
              xclip
              xdotool
              xvfb-run
            ]);
            shellHook =
              let
                runtimeLibraries = pkgs.lib.makeLibraryPath (with pkgs; [
                  libx11
                  libxcursor
                  libxi
                  libxkbcommon
                  libxrandr
                  vulkan-loader
                ]);
              in
              ''
                export LD_LIBRARY_PATH="${runtimeLibraries}''${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
                lvp_icd=("${pkgs.mesa}"/share/vulkan/icd.d/lvp_icd*.json)
                export VK_DRIVER_FILES="''${lvp_icd[0]}"
                export WGPU_BACKEND=vulkan
              '';
          };
        }
      );
    };
}
