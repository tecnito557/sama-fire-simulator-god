import requests

# Bounding box de toda la Reserva Biológica Cordillera de Sama
# Fuente: globalnationalparks.com (21°17'25.7"S 64°56'29"W a 21°48'19.8"S 65°07'39.6"W)
# Se añade un margen de seguridad de ~0.02° para cubrir toda el área
SOUTH = -21.83
NORTH = -21.27
WEST = -65.15
EAST = -64.805
API_KEY = "cac205cd303a667801dba42154513619"
OUTPUT_FILE = "reserva_sama_relieve.tif"

URL = (
    "https://portal.opentopography.org/API/globaldem"
    f"?demtype=SRTMGL1"
    f"&south={SOUTH}&north={NORTH}&west={WEST}&east={EAST}"
    f"&outputFormat=GTiff&API_Key={API_KEY}"
)

print("Descargando modelo de elevación digital para la Reserva de Sama...")
print(f"Bounding box: S={SOUTH} N={NORTH} W={WEST} E={EAST}")

try:
    response = requests.get(URL, stream=True, timeout=300)
    response.raise_for_status()

    with open(OUTPUT_FILE, "wb") as f:
        for chunk in response.iter_content(chunk_size=8192):
            f.write(chunk)

    print(f"Descarga exitosa. Archivo guardado como: {OUTPUT_FILE}")

except requests.exceptions.HTTPError as e:
    print(f"Error HTTP {response.status_code}: {e}")
    if response.status_code == 401:
        print("Revise que la API Key sea válida.")
    elif response.status_code == 400:
        print("Revise los parámetros del bounding box.")
except requests.exceptions.ConnectionError:
    print("Error de conexión. Verifique su conexión a internet.")
except requests.exceptions.Timeout:
    print("La conexión al servidor expiró. Intente nuevamente.")
except requests.exceptions.RequestException as e:
    print(f"Error inesperado en la petición: {e}")
except Exception as e:
    print(f"Error inesperado: {e}")
