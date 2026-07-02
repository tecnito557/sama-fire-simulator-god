"""
Genera assets de terreno para la aplicacion web desde reserva_sama_relieve.tif.

Salidas en public/ (raiz del proyecto Angular):
  relieve.png       — imagen hillshaded + colormap terrain para Leaflet ImageOverlay
  relieve_elev.json — elevacion, pendiente y aspecto por celda para el modelo de fuego

Uso:
  cd src/app/Simulacion
  python generar_assets.py
"""
import json
import sys
from pathlib import Path

try:
    from PIL import Image
    import numpy as np
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
except ImportError as e:
    sys.exit(f"pip install pillow numpy matplotlib\n{e}")

SCRIPT_DIR   = Path(__file__).parent
TIF_PATH     = SCRIPT_DIR / "reserva_sama_relieve.tif"
PROJECT_ROOT = SCRIPT_DIR.parent.parent.parent
OUT_DIR      = PROJECT_ROOT / "public"

SOUTH, NORTH = -21.83, -21.27
WEST,  EAST  = -65.15, -64.805
MEAN_LAT     = (SOUTH + NORTH) / 2

# Factor de downsampling para el JSON (SCALE=8 → ~30*8=240 m/celda)
SCALE      = 8
SUN_AZ_DEG = 315   # azimut del sol (NW, convencion cartografica estandar)
SUN_EL_DEG = 45    # elevacion del sol sobre el horizonte


# ---------------------------------------------------------------------------
# Geometria
# ---------------------------------------------------------------------------

def pixel_size_m(h: int, w: int) -> tuple[float, float]:
    """Retorna (dy_m, dx_m): metros por pixel en fila y columna."""
    dy = (NORTH - SOUTH) / h * 111_000
    dx = (EAST - WEST)   / w * 111_000 * np.cos(np.radians(MEAN_LAT))
    return dy, dx


# ---------------------------------------------------------------------------
# Terreno
# ---------------------------------------------------------------------------

def compute_terrain(
    elev: np.ndarray, dy_m: float, dx_m: float
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """
    Calcula desde la grilla de elevacion (fila 0 = Norte):
      slope_pct  — pendiente en % (magnitud del gradiente horizontal)
      aspect_deg — direccion de maximo ascenso en grados CW desde Norte [0, 360)
      hillshade  — sombra normalizada [0, 1] modelo Lambertiano

    Convention:
      axis 0 crece hacia el Sur  → dy_m > 0
      axis 1 crece hacia el Este → dx_m > 0
    """
    dz_ds, dz_de = np.gradient(elev, dy_m, dx_m)
    dz_dN = -dz_ds   # gradiente hacia el Norte
    dz_dE =  dz_de   # gradiente hacia el Este

    slope_pct  = np.sqrt(dz_dN**2 + dz_dE**2) * 100          # % de pendiente
    aspect_deg = np.degrees(np.arctan2(dz_dE, dz_dN)) % 360  # CW desde Norte

    # Hillshade Lambertiano
    slope_rad  = np.arctan(slope_pct / 100)
    aspect_rad = np.radians(aspect_deg)
    sun_az     = np.radians(SUN_AZ_DEG)
    sun_el     = np.radians(SUN_EL_DEG)

    shade = (
        np.cos(sun_el) * np.sin(slope_rad) * np.cos(aspect_rad - sun_az)
        + np.sin(sun_el) * np.cos(slope_rad)
    )
    hillshade = np.clip(shade, 0.05, 1.0)   # 0.05 evita negro total en sombras
    return slope_pct, aspect_deg, hillshade


# ---------------------------------------------------------------------------
# Imagen
# ---------------------------------------------------------------------------

def build_png(elev: np.ndarray, hillshade: np.ndarray) -> Image.Image:
    """Colormap 'terrain' multiplicado por hillshade → RGBA PNG."""
    norm = (elev - elev.min()) / (elev.max() - elev.min())
    cmap = plt.get_cmap("terrain")
    rgba = cmap(norm).astype(np.float64)              # H×W×4
    rgba[:, :, :3] *= hillshade[:, :, np.newaxis]     # multiply-blend
    rgba[:, :,  3]  = 1.0
    return Image.fromarray((rgba * 255).astype(np.uint8), mode="RGBA")


# ---------------------------------------------------------------------------
# Downsampling
# ---------------------------------------------------------------------------

def block_mean(arr: np.ndarray, scale: int) -> np.ndarray:
    """Promedio en bloques (area averaging). Conserva fila 0 = Norte."""
    h, w   = arr.shape
    h2, w2 = h // scale, w // scale
    return (
        arr[: h2 * scale, : w2 * scale]
        .reshape(h2, scale, w2, scale)
        .mean(axis=(1, 3))
    )


def fmt(arr: np.ndarray, decimals: int) -> list:
    return [round(float(v), decimals) for v in arr.flatten()]


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

def main() -> None:
    if not TIF_PATH.exists():
        sys.exit(f"TIF no encontrado: {TIF_PATH}")

    OUT_DIR.mkdir(parents=True, exist_ok=True)

    print(f"Leyendo {TIF_PATH.name} ...")
    img  = Image.open(TIF_PATH)
    elev = np.array(img, dtype=np.float32)
    h, w = elev.shape
    dy_m, dx_m = pixel_size_m(h, w)
    print(f"  {w}x{h} px  |  {elev.min():.0f}–{elev.max():.0f} m  |  ~{dy_m:.1f}x{dx_m:.1f} m/px")

    # ---- PNG ---------------------------------------------------------------
    print("Calculando hillshade y pendiente ...")
    slope_pct, aspect_deg, hs = compute_terrain(elev, dy_m, dx_m)

    png_path = OUT_DIR / "relieve.png"
    build_png(elev, hs).save(png_path, optimize=True)
    png_kb = png_path.stat().st_size // 1024
    print(f"  relieve.png guardado  ({png_kb} KB)")

    # ---- JSON downsampled --------------------------------------------------
    elev_ds   = block_mean(elev,       SCALE)
    slope_ds  = block_mean(slope_pct,  SCALE)
    aspect_ds = block_mean(aspect_deg, SCALE)
    gs_h, gs_w = elev_ds.shape

    payload = {
        "bounds": {"south": SOUTH, "north": NORTH, "west": WEST, "east": EAST},
        "width":    gs_w,
        "height":   gs_h,
        "elevMin":  round(float(elev.min()), 1),
        "elevMax":  round(float(elev.max()), 1),
        # Fila 0 = Norte, columna 0 = Oeste  (igual que el PNG y Leaflet)
        "elev":   fmt(elev_ds,   1),   # metros sobre el nivel del mar
        "slope":  fmt(slope_ds,  1),   # % de pendiente
        "aspect": fmt(aspect_ds, 1),   # grados CW desde Norte (direccion cuesta arriba)
    }
    json_path = OUT_DIR / "relieve_elev.json"
    with open(json_path, "w") as f:
        json.dump(payload, f, separators=(",", ":"))
    json_kb = json_path.stat().st_size // 1024
    print(f"  relieve_elev.json guardado  ({gs_w}x{gs_h} grid, {json_kb} KB)")

    print("\nListo. Ejecuta 'ng serve' y recarga el navegador.")


if __name__ == "__main__":
    main()
