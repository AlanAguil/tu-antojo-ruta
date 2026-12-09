// reglas-negocio.js - Módulo 4: precios por volumen (RN-03), crédito (RN-04), pedido mínimo e indicadores
// Funciones puras: no tocan el DOM ni IndexedDB

const PEDIDO_MINIMO = 200;

function redondear(monto) {
    return Math.round(monto * 100) / 100;
}

function calcularPartida(producto, cantidad) {
    const esMayoreo = cantidad >= producto.minimoMayoreo;
    const precioAplicado = esMayoreo ? producto.precioMayoreo : producto.precioUnitario;

    return {
        sku: producto.sku,
        cantidad: cantidad,
        precioAplicado: precioAplicado,
        subtotal: redondear(precioAplicado * cantidad)
    };
}

function calcularPedido(carrito, productos) {
    const items = Object.keys(carrito).map((sku) => {
        const producto = productos.find((p) => p.sku === sku);
        if (!producto) {
            throw new Error(`Producto con SKU ${sku} no encontrado`);
        }
        return calcularPartida(producto, carrito[sku]);
    });

    const total = items.reduce((suma, item) => suma + item.subtotal, 0);

    return { items: items, totalPedido: redondear(total) };
}

function validarCantidad(producto, cantidad) {
    if (!Number.isInteger(cantidad) || cantidad <= 0) {
        return 'La cantidad debe ser un número entero mayor a 0.';
    }

    if (cantidad > producto.stockDisponible) {
        return `La cantidad máxima disponible es ${producto.stockDisponible}.`;
    }

    return null;
}

function creditoPermitido(totalPedido, tienda) {
    return Boolean(tienda) && totalPedido <= Number(tienda.limiteCredito || 0);
}

function validarPedido(pedido, tienda) {
    const errores = [];

    if (pedido.items.length === 0) {
        return errores;
    }

    if (pedido.totalPedido < PEDIDO_MINIMO) {
        errores.push(`El pedido mínimo es de $${PEDIDO_MINIMO}`);
    }

    if (pedido.metodoPago === 'credito' && !creditoPermitido(pedido.totalPedido, tienda)) {
        errores.push('Crédito no permitido para este pedido');
    }

    return errores;
}

function esDeHoy(fechaISO) {
    return new Date(fechaISO).toDateString() === new Date().toDateString();
}

function calcularIndicadores(visitas) {
    const indicadores = {
        visitas: visitas.length,
        tiendasVisitadas: new Set(visitas.map((v) => v.idTienda)).size,
        pedidos: 0,
        montoTotal: 0,
        montoContado: 0,
        montoCredito: 0,
        ticketPromedio: 0,
        enSitio: 0,
        fueraRango: 0,
        manual: 0,
        anaquelCritico: 0,
        mantenimiento: 0,
        productos: {}
    };

    visitas.forEach((visita) => {
        if (visita.validacionGeocerca === 'en_sitio') indicadores.enSitio++;
        if (visita.validacionGeocerca === 'fuera_rango') indicadores.fueraRango++;
        if (visita.validacionGeocerca === 'manual') indicadores.manual++;
        if (visita.estadoExhibidor === 'vacio' || visita.estadoExhibidor === 'invadido') {
            indicadores.anaquelCritico++;
        }
        if (visita.requiereMantenimiento) indicadores.mantenimiento++;

        if (visita.items.length === 0) {
            return;
        }

        indicadores.pedidos++;
        indicadores.montoTotal += visita.totalPedido;
        if (visita.metodoPago === 'credito') {
            indicadores.montoCredito += visita.totalPedido;
        } else {
            indicadores.montoContado += visita.totalPedido;
        }

        visita.items.forEach((item) => {
            indicadores.productos[item.sku] = (indicadores.productos[item.sku] || 0) + item.cantidad;
        });
    });

    indicadores.montoTotal = redondear(indicadores.montoTotal);
    indicadores.montoContado = redondear(indicadores.montoContado);
    indicadores.montoCredito = redondear(indicadores.montoCredito);
    if (indicadores.pedidos > 0) {
        indicadores.ticketPromedio = redondear(indicadores.montoTotal / indicadores.pedidos);
    }

    return indicadores;
}
