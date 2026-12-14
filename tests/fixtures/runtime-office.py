"""Round-trip Agent deliverables inside Portal without network or host packages."""
import numpy as np
import pandas as pd
from docx import Document
from openpyxl import load_workbook
from PIL import Image
from pptx import Presentation
from pypdf import PdfReader, PdfWriter

label = "季度销售额"
data = pd.DataFrame({label: np.array([2, 3, 5])})
data.to_excel("表格.xlsx", engine="xlsxwriter", index=False)
sheet = load_workbook("表格.xlsx").active
assert sheet["A1"].value == label and sum(cell.value for cell in sheet["A"][1:]) == 10
Image.new("RGB", (40, 40), "green").save("图.png")
doc = Document()
doc.add_heading(label)
doc.add_picture("图.png")
doc.save("报告.docx")
assert Document("报告.docx").paragraphs[0].text == label
slides = Presentation()
slides.slides.add_slide(slides.slide_layouts[0]).shapes.title.text = label
slides.save("演示.pptx")
assert Presentation("演示.pptx").slides[0].shapes.title.text == label
writer = PdfWriter()
writer.add_blank_page(width=100, height=200)
writer.write("示例.pdf")
assert PdfReader("示例.pdf").pages[0].mediabox.height == 200
print("OFFICE_RUNTIME_OK")
