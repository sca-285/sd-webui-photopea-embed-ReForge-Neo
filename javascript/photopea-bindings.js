/* Setup and navigation */
// Works with Gradio 3.41 (A1111 / old Forge), Gradio 4.40 (Forge Neo) and Gradio 6 (reForge, Neo's
// gradio6 branch). Gradio 6 mounts tabs and accordions lazily the first time they are opened and
// moved tab buttons from `.tab-nav > button` to `.tab-wrapper > [role=tablist] > button`, so nothing
// here assumes that an element exists before its tab was opened: we wait for it instead.
var photopeaWindow = null;
var photopeaIframe = null;
var photopeaIframeReady = false;
var photopeaReadyWaiters = [];

const PHOTOPEA_IFRAME_ID = "webui-photopea-iframe";
const PHOTOPEA_TAB_ID = "photopea_embed";

// Called by the iframe set up on photopea_tab.py, and by the fallback watcher below. Also called
// again when Gradio remounts the tab and the iframe reloads.
function onPhotopeaLoaded(iframe) {
    console.log("Photopea iFrame loaded");
    photopeaWindow = iframe.contentWindow;
    photopeaIframe = iframe;
    photopeaIframeReady = true;
    applyPhotopeaIframeHeight();

    const waiters = photopeaReadyWaiters;
    photopeaReadyWaiters = [];
    // Give Photopea a moment to register its message handler after the load event.
    setTimeout(() => waiters.forEach(resolve => resolve()), 300);

    ensurePhotopeaGalleryButtons();
}

// In case the inline `onload` attribute is stripped or fired before this script ran, watch for the
// iframe and hook it ourselves.
function watchPhotopeaIframe() {
    const iframe = gradioApp().getElementById(PHOTOPEA_IFRAME_ID);
    if (!iframe || iframe === photopeaIframe || iframe.dataset.photopeaHooked) return;
    iframe.dataset.photopeaHooked = "1";
    iframe.addEventListener("load", () => onPhotopeaLoaded(iframe));
}

// Resolves once a mounted, loaded Photopea iframe is available.
function waitForPhotopeaReady(timeoutMs = 30000) {
    if (photopeaIframeReady && photopeaIframe && photopeaIframe.isConnected) {
        return Promise.resolve();
    }
    photopeaIframeReady = false;
    watchPhotopeaIframe();
    return new Promise((resolve, reject) => {
        photopeaReadyWaiters.push(resolve);
        setTimeout(() => reject(new Error("Photopea iframe did not load in time")), timeoutMs);
    });
}

// Polls for an element until it exists. `query` is a selector or a function returning an element.
function waitForElement(query, timeoutMs = 8000, root = null) {
    const find = typeof query === "function"
        ? query
        : () => (root || gradioApp()).querySelector(query);
    return new Promise((resolve, reject) => {
        const started = Date.now();
        const poll = () => {
            const elem = find();
            if (elem) {
                resolve(elem);
            } else if (Date.now() - started > timeoutMs) {
                reject(new Error(`[Photopea] Timed out waiting for ${query}`));
            } else {
                setTimeout(poll, 50);
            }
        };
        poll();
    });
}

// Tab buttons of a gr.Tabs element across Gradio versions (3.41/4.x `.tab-nav`, 5/6 `[role=tablist]`
// and the Gradio 6 overflow menu).
function getTabButtons(tabsElem) {
    if (!tabsElem) return [];
    let buttons = tabsElem.querySelectorAll(
        ":scope > .tab-wrapper > [role=tablist] > button, " +
        ":scope > .tab-wrapper > .overflow-menu button, " +
        ":scope > .tab-nav > button, " +
        ":scope > div > [role=tablist] > button");
    if (!buttons.length) {
        buttons = tabsElem.querySelectorAll("div.tab-nav > button, [role=tablist] > button");
    }
    return Array.from(buttons);
}

// Finds a tab button by its elem_id (Gradio 6 gives it `<elem_id>-button`), then by its label.
function findTabButton(tabsElem, elemId, label) {
    if (elemId) {
        const byId = gradioApp().getElementById(`${elemId}-button`);
        if (byId) return byId;
    }
    return getTabButtons(tabsElem).find(button => button.textContent.trim() === label) || null;
}

// Switches to the "Photopea" tab by finding and clicking on the DOM button.
function goToPhotopeaTab() {
    const button = findTabButton(gradioApp().querySelector("#tabs"), `tab_${PHOTOPEA_TAB_ID}`, "Photopea");
    if (button) {
        button.click();
    } else if (typeof switch_to_tab === "function") {
        switch_to_tab(PHOTOPEA_TAB_ID);
    } else {
        console.warn("[Photopea] Could not find the Photopea tab button");
    }
}

// Navigates the UI to the "Inpaint Upload" tab under the img2img tab and resolves once its image
// inputs exist (on Gradio 6 they are only mounted after the tab is opened).
async function goToImg2ImgInpaintUpload() {
    switch_to_img2img();
    const img2imgTabs = await waitForElement("#mode_img2img");
    const inpaintButton = await waitForElement(
        () => findTabButton(img2imgTabs, "img2img_inpaint_upload_tab", "Inpaint upload"));
    inpaintButton.click();
    const baseInput = await waitForElement("#img_inpaint_base input[type='file']");
    const maskInput = await waitForElement("#img_inpaint_mask input[type='file']");
    return { baseInput, maskInput };
}

/* Gallery "Send to Photopea" buttons */

const PHOTOPEA_GALLERY_TABS = ["txt2img", "img2img", "extras"];

// Adds the button to each gallery whose button row is mounted. Safe to call repeatedly: Gradio 6
// mounts the img2img and extras rows only when their tab is first opened.
function ensurePhotopeaGalleryButtons() {
    PHOTOPEA_GALLERY_TABS.forEach(createSendToPhotopeaButton);
}

// Creates a button in one of the WebUI galleries that will get the currently selected image.
function createSendToPhotopeaButton(tabname) {
    const queryId = `image_buttons_${tabname}`;
    const buttonId = `${queryId}_open_in_photopea`;
    if (gradioApp().getElementById(buttonId)) return;

    const existingButton = gradioApp().querySelector(`#${queryId} button`);
    if (!existingButton) return;

    const newButton = existingButton.cloneNode(true);
    newButton.style.display = "flex";
    newButton.id = buttonId;
    newButton.title = "Send to Photopea";
    newButton.textContent = "\u{1F99C}";
    newButton.removeAttribute("disabled");
    newButton.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        openImageInPhotopea(gradioApp().querySelector(`#${tabname}_gallery`));
    });
    existingButton.parentNode.appendChild(newButton);
}

// iFrame height slider: resizes the embed without a round trip to the server.
function applyPhotopeaIframeHeight() {
    const iframe = gradioApp().getElementById(PHOTOPEA_IFRAME_ID);
    const slider = gradioApp().querySelector("#photopeaIframeSlider input[type=number], #photopeaIframeSlider input[type=range]");
    if (iframe && slider && slider.value) iframe.style.height = `${slider.value}px`;
}

function hookPhotopeaIframeSlider() {
    gradioApp().querySelectorAll("#photopeaIframeSlider input").forEach(input => {
        if (input.dataset.photopeaHooked) return;
        input.dataset.photopeaHooked = "1";
        input.addEventListener("input", applyPhotopeaIframeHeight);
        input.addEventListener("change", applyPhotopeaIframeHeight);
    });
}

function photopeaOnUiUpdate() {
    watchPhotopeaIframe();
    ensurePhotopeaGalleryButtons();
    hookPhotopeaIframeSlider();
}

if (typeof onElementMounted === "function") {
    // reForge (Gradio 6): fires once per element when lazily mounted tabs appear.
    onElementMounted(`#${PHOTOPEA_IFRAME_ID}`, watchPhotopeaIframe);
    onElementMounted("#photopeaIframeSlider input", hookPhotopeaIframeSlider);
    PHOTOPEA_GALLERY_TABS.forEach(tabname =>
        onElementMounted(`#image_buttons_${tabname} button`, () => createSendToPhotopeaButton(tabname)));
}
if (typeof onUiLoaded === "function") onUiLoaded(photopeaOnUiUpdate);
if (typeof onAfterUiUpdate === "function") {
    onAfterUiUpdate(photopeaOnUiUpdate);
} else if (typeof onUiUpdate === "function") {
    onUiUpdate(photopeaOnUiUpdate);
}

/* Image transfer functions */

// Returns true if the "Active Layer Only" checkbox is ticked, false otherwise.
function activeLayerOnly() {
    return gradioApp()
        .getElementById("photopea-use-active-layer-only")
        .querySelector("input[type=checkbox]").checked;
}

// Finds the image to send from a WebUI gallery: the preview if one is open, then the selected
// thumbnail, then the first image.
function findGalleryImage(gallery) {
    if (!gallery) return null;
    return gallery.querySelector(".preview img, [data-testid='detailed-image'], .media-button img")
        || gallery.querySelector(".thumbnail-item.selected img")
        || gallery.querySelector("img");
}

// Gets the currently selected image in a WebUI gallery and opens it in Photopea.
async function openImageInPhotopea(originGallery) {
    const outgoingImg = findGalleryImage(originGallery)
        || findGalleryImage(gradioApp().querySelector("#txt2img_gallery"))
        || findGalleryImage(gradioApp().querySelector("#img2img_gallery"))
        || findGalleryImage(gradioApp().querySelector("#extras_gallery"));

    if (!outgoingImg) {
        console.error("[Photopea] Could not find image");
        alert("Could not find the image in the gallery. Try clicking the image first.");
        return;
    }
    // Read everything we need before switching tabs, in case Gradio unmounts the gallery.
    const imageSrc = outgoingImg.src;
    const imageWidth = outgoingImg.naturalWidth;
    const imageHeight = outgoingImg.naturalHeight;

    goToPhotopeaTab();
    try {
        await waitForPhotopeaReady();
    } catch (e) {
        console.error("[Photopea]", e);
        return;
    }

    const response = await postMessageToPhotopea(getPhotopeaScriptString(getActiveDocumentSize));
    const activeDocSize = String(response[0]).split(",").map(Number);
    const imageSizeMatches = !(imageWidth > activeDocSize[0] || imageHeight > activeDocSize[1]);

    blobTob64(imageSrc, (imageData) => {
        postMessageToPhotopea(`app.open("${imageData}", null, ${imageSizeMatches});`)
            .then(() => {
                if (imageSizeMatches) {
                    postMessageToPhotopea(`app.activeDocument.activeLayer.rasterize();`);
                } else {
                    postMessageToPhotopea(`alert("New document created because image is bigger");`);
                }
            });
    });
}

// Asks Photopea for the current image (flattened, or only the active layer) as a PNG blob.
async function getImageBlobFromPhotopea() {
    // Photopea only allows exporting the whole image, so in case "Active layer only" is selected in
    // the UI, instead of just requesting the image to be saved, we also make all non-selected
    // layers invisible.
    const saveMessage = activeLayerOnly()
        ? getPhotopeaScriptString(exportSelectedLayerOnly)
        : 'app.activeDocument.saveToOE("png");';
    const resultArray = await postMessageToPhotopea(saveMessage);
    // The first index of the payload is an ArrayBuffer of the image.
    return b64toBlob(base64ArrayBuffer(resultArray[0]), "image/png");
}

// Requests the image from Photopea, then sends it to the WebUI.
async function getAndSendImageToWebUITab(webUiTab, sendToControlnet, imageWidgetIndex) {
    try {
        const blob = await getImageBlobFromPhotopea();
        await sendImageToWebUi(webUiTab, sendToControlnet, parseInt(imageWidgetIndex, 10) || 0, blob);
    } catch (e) {
        console.error("[Photopea] Could not send the image to the WebUI:", e);
    }
}

// Send image to a specific image widget in a Web UI tab. This basically navigates the DOM graph via
// queries, and magically presses buttons. You web developers sure work some dark magic.
async function sendImageToWebUi(webUiTab, sendToControlNet, controlnetModelIndex, blob) {
    const file = new File([blob], "photopea_output.png", { type: "image/png" });

    switch (webUiTab) {
        case "txt2img":
            switch_to_txt2img();
            break;
        case "img2img":
            switch_to_img2img();
            break;
        case "extras":
            switch_to_extras();
            break;
    }

    if (sendToControlNet) {
        await setImageOnControlNetInput(webUiTab, controlnetModelIndex, file);
        return;
    }

    // For regular tabs, it's less involved - we can simply set the image on input directly. The
    // tab may only now be mounting (Gradio 6), so wait for its input.
    const preferred = {
        img2img: "#img2img_image input[type='file']",
        extras: "#extras_image input[type='file']",
    }[webUiTab];
    const imageInput = await waitForElement(() =>
        (preferred && gradioApp().querySelector(preferred))
        || gradioApp().getElementById(`mode_${webUiTab}`)?.querySelector("input[type='file']")
        || gradioApp().getElementById(`tab_${webUiTab}`)?.querySelector("input[type='file']"));
    setImageOnInput(imageInput, file);
}

// I couldn't figure out a way to inject a mask directly on an image widget. So to have an easy way
// of masking inpainting via selection, we send the image to "Inpaint Upload", and create a mask
// from selection.
async function sendImageWithMaskSelectionToWebUi() {
    // Start by verifying if there actually is a selection in the document.
    const response = await postMessageToPhotopea(getPhotopeaScriptString(selectionExists));
    if (response[0] === false) {
        // In case there isn't, do an in-photopea alert (which is less intrusive but more visible).
        postMessageToPhotopea(`alert("No selection in active document!");`);
        return;
    }

    // Get both images out of Photopea before leaving its tab: Gradio 6 may unmount the iframe.
    const maskMessage =
        getPhotopeaScriptString(createMaskFromSelection) + // 1. Create the mask
        getPhotopeaScriptString(exportSelectedLayerOnly) + // 2. Function that exports the image
        `app.activeDocument.activeLayer.remove();`;        // 3. Removes the temp mask layer
    const maskResult = await postMessageToPhotopea(maskMessage);
    const maskBlob = b64toBlob(base64ArrayBuffer(maskResult[0]), "image/png");
    const imageBlob = await getImageBlobFromPhotopea();

    try {
        const { baseInput, maskInput } = await goToImg2ImgInpaintUpload();
        setImageOnInput(maskInput, new File([maskBlob], "photopea_mask.png", { type: "image/png" }));
        setImageOnInput(baseInput, new File([imageBlob], "photopea_output.png", { type: "image/png" }));
    } catch (e) {
        console.error("[Photopea] Could not open Inpaint upload:", e);
    }
}

/* ControlNet */

function isAccordionOpen(accordion) {
    const label = accordion.querySelector(":scope > .label-wrap, :scope > button.label-wrap, .label-wrap");
    if (label) return label.classList.contains("open");
    return !controlNetAccordionIsCollapsed(accordion);
}

function openAccordion(accordion) {
    if (!accordion || isAccordionOpen(accordion)) return;
    const toggle = accordion.querySelector(".label-wrap") || accordion.querySelector("span.icon");
    if (toggle) toggle.click();
}

// Sends the image to the ControlNet unit `unitIndex` of a tab. Handles Forge / reForge / Forge Neo
// "ControlNet Integrated" (one InputAccordion per unit with a ForgeCanvas) and the A1111
// sd-webui-controlnet extension (one tab per unit).
async function setImageOnControlNetInput(webUiTab, unitIndex, file) {
    const genTab = webUiTab === "img2img" ? "img2img" : "txt2img";
    const container = await waitForElement(() =>
        gradioApp().querySelector(`#${genTab}_controlnet #controlnet, #${genTab}_controlnet`)
        || gradioApp().querySelector(`#${genTab}_script_container #controlnet`));
    const accordion = container.id === "controlnet" ? container
        : (container.querySelector("#controlnet") || container);
    openAccordion(accordion);

    // Forge family: wait for the unit accordions, open the one we want, then use its canvas input.
    const forgeUnits = () => accordion.querySelectorAll(".cnet-unit-enabled-accordion");
    const forgeInputQuery = `#${genTab}_controlnet_ControlNet-${unitIndex}_input_image input[type='file']`;
    // A1111 extension: units are tabs.
    const a1111Tabs = () => getTabButtons(accordion.querySelector(".tabs, .gradio-tabs") || accordion);

    await waitForElement(() => forgeUnits().length || accordion.querySelector("input[type='file']"), 8000)
        .catch(() => null);

    let imageInput = null;
    const units = forgeUnits();
    if (units.length) {
        const unit = units[Math.min(unitIndex, units.length - 1)];
        openAccordion(unit);
        imageInput = await waitForElement(forgeInputQuery, 1500).catch(() => null);
        if (!imageInput && genTab === "img2img") {
            // On img2img the unit reuses the img2img image until "Upload independent control
            // image" is ticked; tick it so the unit's own canvas is shown.
            const independent = gradioApp().querySelector(
                `#${genTab}_controlnet_ControlNet-${unitIndex}_controlnet_same_img2img_checkbox input[type=checkbox]`);
            if (independent && !independent.checked) independent.click();
        }
        if (!imageInput) imageInput = await waitForElement(forgeInputQuery);
    } else {
        const tabs = a1111Tabs();
        if (tabs.length > 1 && tabs[unitIndex]) tabs[unitIndex].click();
        // HACK: multiplying the index by 2 to match the proper input on the newest ControlNet
        // extension was determined empirically and will likely break in the future (as all other
        // DOM-based addressing tends to)
        imageInput = await waitForElement(() =>
            accordion.querySelectorAll("input[type='file']")[unitIndex * 2]
            || accordion.querySelector("input[type='file']"));
    }
    setImageOnInput(imageInput, file);
}

// Gradio's image widgets are inputs. To set the image in one, we set the image on the input and
// force it to refresh.
function setImageOnInput(imageInput, file) {
    // Createa a data transfer element to set as the data in the input.
    const dt = new DataTransfer();
    dt.items.add(file);
    const list = dt.files;

    // Actually set the image in the image widget.
    imageInput.files = list;

    // Foce the image widget to update with the new image, after setting its source files.
    const event = new Event('change', {
        'bubbles': true,
        "composed": true
    });
    imageInput.dispatchEvent(event);
}

// Transforms a JS function body into a string that can be passed as a message to Photopea.
function getPhotopeaScriptString(func) {
    return func.toString() + `${func.name}();`
}

// Posts a message and receives back a promise that will eventually return a 2-element array. One of
// them will be Photopea's "done" message, and the other the actual payload.
async function postMessageToPhotopea(message) {
    if (!photopeaWindow || !photopeaIframe || !photopeaIframe.isConnected) {
        const iframe = gradioApp().getElementById(PHOTOPEA_IFRAME_ID);
        if (!iframe) throw new Error("[Photopea] The Photopea iframe is not mounted");
        photopeaIframe = iframe;
        photopeaWindow = iframe.contentWindow;
    }
    var request = new Promise(function (resolve, reject) {
        var responses = [];
        var photopeaMessageHandle = function (response) {
            // Ignore messages from other frames (e.g. ControlNet's own Photopea editor).
            if (response.source !== photopeaWindow) return;
            responses.push(response.data);
            // Photopea will first return the resulting data as a message to the parent window, then
            // another message saying "done". When we receive the latter, we fulfill the promise.
            if (response.data == "done") {
                window.removeEventListener("message", photopeaMessageHandle);
                resolve(responses)
            }
        };
        // Add a listener to wait for Photopea's response messages.
        window.addEventListener("message", photopeaMessageHandle);
    });
    // Actually execute the request to Photopea.
    photopeaWindow.postMessage(message, "*");
    return await request;
}

// Gradio keeps changing how their DOM works, so we just use some heuristic here to find out
// which child div is the one that contains the ControlNet image inputs. If that one is not
// displayed, we consider the accordion is closed. Other methods include direct indices, or
// checking if the arrow is tilted 90 degrees on the style, both seemed flakier.
function controlNetAccordionIsCollapsed(controlNetDiv) {
    // Get the immediate children of the ControlNet accordion. One of them will contain the
    // actual image widgets.
    const directDescendents = controlNetDiv.children;
    // All of the image iframes are contained within the same content div, so we can use any.
    const sampleIframe = controlNetDiv.querySelectorAll("iframe")[0];

    for(var i = 0; i < directDescendents.length; i++) {
        if(directDescendents[i].contains(sampleIframe)) {
            return directDescendents[i].style['display'] === 'none';
        }
    }
    // As a fallback, to prevent constantly triggering the toggle in case future versions break
    // this heuristic, we just return false.
    return false;
}
