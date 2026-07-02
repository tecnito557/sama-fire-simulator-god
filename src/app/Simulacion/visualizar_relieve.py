from pathlib import Path
from PIL import Image
import numpy as np
import matplotlib
matplotlib.use("Agg")           # sin ventana interactiva — solo guardado
import matplotlib.pyplot as plt
from mpl_toolkits.mplot3d import Axes3D  # noqa: F401

SOUTH, NORTH = -21.83, -21.27
WEST, EAST   = -65.15, -64.805

SCRIPT_DIR   = Path(__file__).parent
OUT_DIR      = SCRIPT_DIR.parent.parent.parent / "public"

img       = Image.open(SCRIPT_DIR / "reserva_sama_relieve.tif")
elevacion = np.array(img, dtype=np.float32)
h, w      = elevacion.shape

print(f"Dimensiones : {w}x{h} píxeles")
print(f"Elevación   : {elevacion.min():.0f} – {elevacion.max():.0f} m")
print(f"Media       : {elevacion.mean():.0f} m")
print(f"Extensión   : {EAST - WEST:.3f}° lon × {NORTH - SOUTH:.2f}° lat")

lon = np.linspace(WEST,  EAST,  w)
lat = np.linspace(SOUTH, NORTH, h)

esquinas = {
    "SO": (WEST, SOUTH), "NO": (WEST, NORTH),
    "NE": (EAST, NORTH), "SE": (EAST, SOUTH),
}

# ── Vista 2D ──────────────────────────────────────────────────────────────────
fig2d, ax = plt.subplots(figsize=(10, 7), facecolor="#1c1917")
ax.set_facecolor("#1c1917")

extent = [WEST, EAST, SOUTH, NORTH]
im = ax.imshow(
    elevacion, cmap="terrain", aspect="auto",
    extent=extent, origin="upper",
)
cb = plt.colorbar(im, ax=ax, label="Elevación (m)", fraction=0.025, pad=0.02)
cb.ax.yaxis.label.set_color("white")
cb.ax.tick_params(colors="white")

ax.set_title("Mapa de elevación – Reserva Cordillera de Sama",
             color="white", fontsize=13, pad=10)
ax.set_xlabel("Longitud (°)", color="white")
ax.set_ylabel("Latitud (°)",  color="white")
ax.tick_params(colors="white")
for spine in ax.spines.values():
    spine.set_edgecolor("#555")

for nombre, (lon_c, lat_c) in esquinas.items():
    ax.plot(lon_c, lat_c, "ro", markersize=5)
    ax.text(lon_c, lat_c, f"  {nombre}\n  ({lon_c:.3f}, {lat_c:.2f})",
            fontsize=7, color="#fca5a5")

fig2d.tight_layout()
out_2d = OUT_DIR / "vista_2d.png"
fig2d.savefig(out_2d, dpi=130, bbox_inches="tight",
              facecolor=fig2d.get_facecolor())
print(f"Guardado: {out_2d}")
plt.close(fig2d)

# ── Vista 3D ──────────────────────────────────────────────────────────────────
stride  = max(1, min(h, w) // 55)
Lon, Lat = np.meshgrid(lon[::stride], lat[::stride])
Z        = elevacion[::stride, ::stride]

fig3d = plt.figure(figsize=(11, 7), facecolor="#1c1917")
ax3d  = fig3d.add_subplot(111, projection="3d")
ax3d.set_facecolor("#1c1917")

surf = ax3d.plot_surface(
    Lon, Lat, Z,
    cmap="terrain", rstride=1, cstride=1,
    linewidth=0, antialiased=False,
)
fig3d.colorbar(surf, ax=ax3d, shrink=0.45, label="Elevación (m)")

ax3d.set_title(f"Relieve 3D – Reserva de Sama  (stride={stride})",
               color="white", fontsize=12, pad=12)
ax3d.set_xlabel("Longitud (°)", color="white", labelpad=8)
ax3d.set_ylabel("Latitud (°)",  color="white", labelpad=8)
ax3d.set_zlabel("Elevación (m)", color="white", labelpad=8)
ax3d.tick_params(colors="white")
ax3d.xaxis.pane.fill = False
ax3d.yaxis.pane.fill = False
ax3d.zaxis.pane.fill = False
ax3d.view_init(elev=30, azim=-60)

for nombre, (lon_c, lat_c) in esquinas.items():
    ri = min(int((NORTH - lat_c) / (NORTH - SOUTH) * h), h - 1)
    ci = min(int((lon_c - WEST)  / (EAST  - WEST)  * w), w - 1)
    z_c = elevacion[ri, ci]
    ax3d.scatter(lon_c, lat_c, z_c, color="#f87171", s=25, zorder=5)
    ax3d.text(lon_c, lat_c, z_c, f" {nombre}", fontsize=7, color="#fca5a5")

fig3d.tight_layout()
out_3d = OUT_DIR / "vista_3d.png"
fig3d.savefig(out_3d, dpi=130, bbox_inches="tight",
              facecolor=fig3d.get_facecolor())
print(f"Guardado: {out_3d}")
plt.close(fig3d)

# ── Vista 3D extra: 4 ángulos + escala Z exagerada ───────────────────────────
EXAG   = 2.5                          # factor de exageración vertical
Z_exag = Z * EXAG

VISTAS = [
    ("SO → NE",  30, -60),
    ("NO → SE",  30,  120),
    ("Cenital",  75,  -45),
    ("Lateral E", 18,  -90),
]

BG = "#0f0f0f"
fig_ex = plt.figure(figsize=(16, 11), facecolor=BG)
fig_ex.suptitle(
    f"Relieve 3D — Reserva Cordillera de Sama  "
    f"(exageración vertical ×{EXAG})",
    color="white", fontsize=13, y=0.98,
)

for idx, (titulo, elev_ang, azim_ang) in enumerate(VISTAS, start=1):
    ax = fig_ex.add_subplot(2, 2, idx, projection="3d")
    ax.set_facecolor(BG)

    s = ax.plot_surface(
        Lon, Lat, Z_exag,
        cmap="terrain", rstride=1, cstride=1,
        linewidth=0, antialiased=False,
        vmin=Z.min() * EXAG, vmax=Z.max() * EXAG,
    )

    ax.set_title(titulo, color="#e2e8f0", fontsize=10, pad=6)
    ax.set_xlabel("Lon",  color="#94a3b8", fontsize=7, labelpad=4)
    ax.set_ylabel("Lat",  color="#94a3b8", fontsize=7, labelpad=4)
    ax.set_zlabel("Alt",  color="#94a3b8", fontsize=7, labelpad=4)
    ax.tick_params(colors="#64748b", labelsize=6)
    ax.xaxis.pane.fill = False
    ax.yaxis.pane.fill = False
    ax.zaxis.pane.fill = False
    ax.xaxis.pane.set_edgecolor("#1e293b")
    ax.yaxis.pane.set_edgecolor("#1e293b")
    ax.zaxis.pane.set_edgecolor("#1e293b")
    ax.view_init(elev=elev_ang, azim=azim_ang)

    for nombre, (lon_c, lat_c) in esquinas.items():
        ri  = min(int((NORTH - lat_c) / (NORTH - SOUTH) * h), h - 1)
        ci  = min(int((lon_c - WEST)  / (EAST  - WEST)  * w), w - 1)
        z_c = elevacion[ri, ci] * EXAG
        ax.scatter(lon_c, lat_c, z_c, color="#f87171", s=18, zorder=5)

cbar_ax = fig_ex.add_axes([0.92, 0.15, 0.015, 0.7])
sm = plt.cm.ScalarMappable(
    cmap="terrain",
    norm=plt.Normalize(vmin=int(Z.min()), vmax=int(Z.max())),
)
sm.set_array([])
cb = fig_ex.colorbar(sm, cax=cbar_ax)
cb.set_label("Elevación real (m)", color="white", fontsize=9)
cb.ax.yaxis.set_tick_params(color="white")
plt.setp(cb.ax.yaxis.get_ticklabels(), color="white", fontsize=8)

out_ex = OUT_DIR / "vista_3d_extra.png"
fig_ex.savefig(out_ex, dpi=130, bbox_inches="tight", facecolor=BG)
print(f"Guardado: {out_ex}")
plt.close(fig_ex)

print("\nImagenes generadas correctamente.")
